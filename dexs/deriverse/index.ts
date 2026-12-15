import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import ADDRESSES from "../../helpers/coreAssets.json";
import { CHAIN } from "../../helpers/chains";
import { queryAllium } from "../../helpers/allium";
import { assertComplete, programEventsSql, u64, u8 } from "../../helpers/alliumSolanaEvents";
import { httpGet } from "../../utils/fetchURL";

// Program ID : https://solscan.io/account/DRVSpZ2YUYYKgZP8XtLhAGtT1zYSCKzeHfb4DgRnrgqD
const API_URL = "https://vol.mainnet.deriverse.io/volumes";
const MARKET = "spot";
const HOUR_SECONDS = 60 * 60;
const DAY_SECONDS = 24 * HOUR_SECONDS;
const HOURLY_START_TIMESTAMP = 1779321600; // 2026-05-21T00:00:00.000Z
const PROGRAM_ID = "DRVSpZ2YUYYKgZP8XtLhAGtT1zYSCKzeHfb4DgRnrgqD";

// Report layouts: @deriverse/kit dist/logs_models.js. Amounts are in the market's currency token, USDC on every spot market.
// spotFees (tag 15, 32 bytes): fees i64 @8 | refPayment i64 @16
// spotFillOrder (tag 11, 56 bytes): crncy i64 @24 | rebates i64 @40
const REPORT = {
  spotFees: { tag: "0F", size: 2 * 32 },
  spotFillOrder: { tag: "0B", size: 2 * 56 },
};

const METRIC = {
  TAKER_FEES: "Taker Fees",
  MAKER_REBATES: "Taker Fees To Makers",
  REFERRAL_PAYMENTS: "Taker Fees To Referrers",
  LP_FEES: "Taker Fees To Liquidity Providers",
};

// The SOL/USDC and cbBTC/USDC pools take 75% of each taker fee net of maker rebates and referral payments. On 2026-12-14
// the instrument accounts' lpPrevDayFees (8Wk2L1yD... 320.56 USDC, 3vzgUvXq... 10.99 USDC) is 75.0% of that day's fees
// net of rebates, between two reads on 2026-12-15 lpDayFees and protocolFees rose by 75% / 25% of the net fees logged in
// between, and the all-time counters (lpAlltimeFees against protocolFees) split 74.4% / 25.6%. USDT/USDC has no
// pool, but its fees are nil (protocolFees 0.000039 USDC since launch), so one share is applied to the whole window.
const LP_SHARE_BPS = 7500;

interface VolumeResponse {
  period?: string;
  market?: string;
  date?: string | null;
  windowStart?: string;
  windowEnd?: string;
  totals?: {
    usd?: number | null;
  };
  coverage?: {
    totalRows?: number;
    rawOnlyRows?: number;
    usdComplete?: boolean;
  };
}

const getDailyVolume = (response: VolumeResponse, context: string) => {
  if (response.coverage && response.coverage.usdComplete === false) {
    throw new Error(`Deriverse volume API has ${response.coverage.rawOnlyRows ?? "some"} rows without USD coverage`);
  }

  const dailyVolume = response.totals?.usd;
  if (dailyVolume === null || dailyVolume === undefined) {
    if (response.coverage?.totalRows === 0) return 0;
    throw new Error(`Deriverse volume API did not return USD volume for ${context}`);
  }

  if (!Number.isFinite(dailyVolume)) {
    throw new Error(`Invalid Deriverse daily volume for ${context}`);
  }

  return dailyVolume;
};

const fetchRangeVolume = async (bucketStartTimestamp: number, bucketEndTimestamp: number) => {
  const response: VolumeResponse = await httpGet(
    `${API_URL}?period=range&startTimestamp=${bucketStartTimestamp}&endTimestamp=${bucketEndTimestamp}&market=${MARKET}`
  );

  if (response.period !== "range" || response.market !== MARKET) {
    throw new Error(`Unexpected Deriverse volume API response for ${bucketStartTimestamp}-${bucketEndTimestamp}`);
  }

  const expectedWindowStart = new Date(bucketStartTimestamp * 1000).toISOString();
  const expectedWindowEnd = new Date(bucketEndTimestamp * 1000).toISOString();
  if (response.windowStart !== expectedWindowStart || response.windowEnd !== expectedWindowEnd) {
    throw new Error(
      `Deriverse volume API returned window ${response.windowStart}-${response.windowEnd}, expected ${expectedWindowStart}-${expectedWindowEnd}`
    );
  }

  return { dailyVolume: getDailyVolume(response, `${bucketStartTimestamp}-${bucketEndTimestamp}`) };
};

const fetchDailyBackfillVolume = async (options: FetchOptions) => {
  const response: VolumeResponse = await httpGet(`${API_URL}?period=day&date=${options.dateString}&market=${MARKET}`);
  const expectedWindowEnd = new Date((Date.parse(`${options.dateString}T00:00:00.000Z`) / 1000 + DAY_SECONDS) * 1000)
    .toISOString()
    .slice(0, 10);

  if (
    response.period !== "day" ||
    response.market !== MARKET ||
    response.date !== options.dateString ||
    response.windowStart !== options.dateString ||
    response.windowEnd !== expectedWindowEnd
  ) {
    throw new Error(`Unexpected Deriverse daily volume API response for ${options.dateString}`);
  }

  return { dailyVolume: getDailyVolume(response, options.dateString) };
};

const fetchVolume = async (options: FetchOptions) => {
  // Hourly slices end at HH:59:59 or HH+1:00:00, and the API only counts one-minute buckets that lie wholly inside
  // the range, so a request ending HH:59:59 leaves out minute HH:59: ask for whole UTC hours instead.
  const bucketStartTimestamp = Math.ceil(options.startTimestamp / HOUR_SECONDS) * HOUR_SECONDS;
  const bucketEndTimestamp = Math.ceil(options.endTimestamp / HOUR_SECONDS) * HOUR_SECONDS;

  if (bucketStartTimestamp >= HOURLY_START_TIMESTAMP) {
    return fetchRangeVolume(bucketStartTimestamp, bucketEndTimestamp);
  }

  // Before HOURLY_START_TIMESTAMP the API has day totals only: book the day in its 00:00 slice
  if (bucketStartTimestamp % DAY_SECONDS !== 0) {
    return { dailyVolume: 0 };
  }

  return fetchDailyBackfillVolume(options);
};

const fetchFees = async (options: FetchOptions) => {
  const { spotFees, spotFillOrder } = REPORT;
  // i64 amounts are read as unsigned, so a set top byte (a negative amount) is counted and stops the run
  const rows = await queryAllium(`${programEventsSql(PROGRAM_ID, options)},
  reports AS (
    SELECT ${u8("data", 0)} AS tag, data FROM program_events WHERE ${u8("data", 0)} IN ('${spotFees.tag}', '${spotFillOrder.tag}')
  ),
  totals AS (
    SELECT
      COALESCE(SUM(IFF(tag = '${spotFees.tag}', ${u64("data", 8)}, 0)), 0)::VARCHAR AS taker_fees,
      COALESCE(SUM(IFF(tag = '${spotFees.tag}', ${u64("data", 16)}, 0)), 0)::VARCHAR AS referral_payments,
      COALESCE(SUM(IFF(tag = '${spotFillOrder.tag}', ${u64("data", 40)}, 0)), 0)::VARCHAR AS maker_rebates,
      COUNT_IF((tag = '${spotFees.tag}' AND (${u8("data", 15)} >= '80' OR ${u8("data", 23)} >= '80'))
        OR (tag = '${spotFillOrder.tag}' AND ${u8("data", 47)} >= '80')) AS negative_amounts
    FROM reports
    WHERE (tag = '${spotFees.tag}' AND LENGTH(data) = ${spotFees.size}) OR (tag = '${spotFillOrder.tag}' AND LENGTH(data) = ${spotFillOrder.size})
  )
  SELECT checks.*, totals.*,
    (SELECT COUNT(*) FROM reports
      WHERE (tag = '${spotFees.tag}' AND LENGTH(data) != ${spotFees.size}) OR (tag = '${spotFillOrder.tag}' AND LENGTH(data) != ${spotFillOrder.size})
    ) AS misread_events
  FROM checks, totals`);

  const [row] = rows;
  assertComplete(row, "deriverse", options);
  if (Number(row.misread_events) > 0)
    throw new Error(`deriverse: ${row.misread_events} fee or fill reports have a layout the adapter does not decode`);
  if (Number(row.negative_amounts) > 0)
    throw new Error(`deriverse: ${row.negative_amounts} fee or fill reports carry a negative fee, rebate or referral amount`);

  const dailyFees = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  dailyFees.add(ADDRESSES.solana.USDC, row.taker_fees, METRIC.TAKER_FEES);
  dailySupplySideRevenue.add(ADDRESSES.solana.USDC, row.maker_rebates, METRIC.MAKER_REBATES);
  dailySupplySideRevenue.add(ADDRESSES.solana.USDC, row.referral_payments, METRIC.REFERRAL_PAYMENTS);
  const netFees = BigInt(row.taker_fees) - BigInt(row.maker_rebates) - BigInt(row.referral_payments);
  if (netFees < 0n)
    throw new Error(`deriverse: maker rebates and referral payments exceed taker fees in the window`);
  const lpFees = (netFees * BigInt(LP_SHARE_BPS)) / 10000n;
  dailySupplySideRevenue.add(ADDRESSES.solana.USDC, lpFees.toString(), METRIC.LP_FEES);
  const dailyRevenue = dailyFees.clone();
  dailyRevenue.subtractToken(ADDRESSES.solana.USDC, row.maker_rebates, METRIC.TAKER_FEES);
  dailyRevenue.subtractToken(ADDRESSES.solana.USDC, row.referral_payments, METRIC.TAKER_FEES);
  dailyRevenue.subtractToken(ADDRESSES.solana.USDC, lpFees.toString(), METRIC.TAKER_FEES);

  return { dailyFees, dailyUserFees: dailyFees.clone(), dailyRevenue, dailyProtocolRevenue: dailyRevenue.clone(), dailySupplySideRevenue };
};

const fetch = async (options: FetchOptions) => {
  const [volume, fees] = await Promise.all([fetchVolume(options), fetchFees(options)]);
  return { ...volume, ...fees };
};


const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.SOLANA],
  start: "2026-04-26",
  dependencies: [Dependencies.ALLIUM],
  methodology: {
    Volume: "Volume of all swaps on the Deriverse platform.",
    Fees: "Taker fees on Deriverse spot trades, read from the spot program's fee reports, in USDC.",
    UserFees: "Taker fees paid by traders on Deriverse spot trades.",
    SupplySideRevenue: "Rebates the spot program pays makers on their fills, the referral payments it logs with each taker fee, and the 75% of taker fees net of those rebates and referral payments that goes to the liquidity pools.",
    Revenue: "The 25% of taker fees, net of maker rebates and referral payments, that Deriverse keeps after the liquidity pools' 75% share.",
    ProtocolRevenue: "The 25% of taker fees, net of maker rebates and referral payments, that Deriverse keeps after the liquidity pools' 75% share. All of it goes to the protocol.",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.TAKER_FEES]: "Fees charged to takers on spot trades, from each spotFees report of the spot program.",
    },
    UserFees: {
      [METRIC.TAKER_FEES]: "Fees charged to takers on spot trades, from each spotFees report of the spot program.",
    },
    Revenue: {
      [METRIC.TAKER_FEES]: "The 25% of taker fees, net of maker rebates and referral payments, left after the liquidity pools' share.",
    },
    ProtocolRevenue: {
      [METRIC.TAKER_FEES]: "The 25% of taker fees, net of maker rebates and referral payments, left after the liquidity pools' share.",
    },
    SupplySideRevenue: {
      [METRIC.MAKER_REBATES]: "Rebates paid to makers on their fills, from each spotFillOrder report of the spot program.",
      [METRIC.REFERRAL_PAYMENTS]: "Referral payments logged with each taker fee, from each spotFees report of the spot program.",
      [METRIC.LP_FEES]: "75% of taker fees net of maker rebates and referral payments, paid to the SOL/USDC and cbBTC/USDC liquidity pools.",
    },
  },
};

export default adapter;
