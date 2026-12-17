import { httpGet } from "../utils/fetchURL";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { createFactoryExports } from "./registry";
import retry from "async-retry";

const BASE_URL = "https://bigquery-api-636134865280.europe-west1.run.app";
const INJECTIVE_DERIVATIVE_API = "https://sentry.exchange.grpc-web.injective.network/api/exchange/derivative";
const INJECTIVE_SPOT_API = "https://sentry.exchange.grpc-web.injective.network/api/exchange/spot";
// default feeRecipient in the helixapp.com bundle; matches BigQuery helix_derivative_volume exactly on 2026-10-25
const HELIX_FEE_RECIPIENT = "inj1zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3t5qxqh";
const USD_QUOTE_DECIMALS = 6;
const MARKETS_PER_REQUEST = 50;
const TRADES_PAGE_SIZE = 100;
// Bound the length of the derivative indexer's repeated marketIds query parameters.
const HISTORY_MARKETS_PER_REQUEST = 100;
// The indexer returned full 1,000-fill pages in the historical replay.
const HISTORY_PAGE_SIZE = 1000;
// Bound the BigQuery wait before falling back and the wait for each indexer request.
const HISTORY_TIMEOUT_MS = 30_000;

interface VolumeConfig {
  endpoint: string;
  tradeHistory?: "spot" | "derivative";
  start: string;
  doublecounted?: boolean;
  methodology?: Record<string, string>;
}

interface FeesConfig {
  endpoint: string;
  feesLabel: string;
  start: string;
  doublecounted?: boolean;
  methodology?: Record<string, string>;
  breakdownMethodology?: Record<string, Record<string, string>>;
}

/** Use BigQuery's matching day, or reconstruct an unavailable day from dated fills. */
function createVolumeAdapter(config: VolumeConfig): SimpleAdapter {
  const fetch = async (options: FetchOptions) => {
    let res: any;
    try {
      res = await httpGet(`${BASE_URL}/${config.endpoint}?start_date=${options.dateString}`,
        config.tradeHistory ? { timeout: HISTORY_TIMEOUT_MS } : undefined);
    } catch (error) {
      if (!config.tradeHistory) throw error;
      console.info(`Injective ${config.endpoint}: BigQuery unavailable for ${options.dateString}. Using the trade indexer.`, error);
    }
    if (Array.isArray(res?.days) && res.days.length === 1 && res.days[0]?.date === options.dateString
      && typeof res.total_volume_usd === "number" && Number.isFinite(res.total_volume_usd) && res.total_volume_usd >= 0) {
      return { dailyVolume: res.total_volume_usd };
    }
    if (config.tradeHistory) {
      return { dailyVolume: await fetchDailyTradeVolume(config.tradeHistory, options) };
    }

    throw new Error(`No data found for the given date: ${options.dateString}`);
  };

  return {
    fetch,
    start: config.start,
    chains: [CHAIN.INJECTIVE],
    ...(config.tradeHistory ? { isExpensiveAdapter: true } : {}),
    ...(config.doublecounted ? { doublecounted: true } : {}),
    ...(config.methodology ? { methodology: config.methodology } : {}),
  };
}

/** Build a fees adapter that requires one row matching the requested day. */
function createFeesAdapter(config: FeesConfig): SimpleAdapter {
  /** Validate the daily row before attributing fees and revenue to the requested date. */
  const fetch = async (options: FetchOptions) => {
    const dailyFees = options.createBalances();
    const res: any = await httpGet(`${BASE_URL}/${config.endpoint}?start_date=${options.dateString}`);
    if (!res || !Array.isArray(res.days) || res.days.length !== 1 || res.days[0]?.date !== options.dateString) {
      throw new Error("No data found for the given date: " + options.dateString);
    }
    dailyFees.addUSDValue(res.exchange_fees_usd, config.feesLabel);

    return {
      dailyFees,
      dailyRevenue: dailyFees,
      dailyHoldersRevenue: dailyFees,
    };
  };

  return {
    fetch,
    start: config.start,
    chains: [CHAIN.INJECTIVE],
    ...(config.doublecounted ? { doublecounted: true } : {}),
    ...(config.methodology ? { methodology: config.methodology } : {}),
    ...(config.breakdownMethodology ? { breakdownMethodology: config.breakdownMethodology } : {}),
  };
}

const MARKET_STATUSES = "marketStatuses=active&marketStatuses=paused&marketStatuses=expired&marketStatuses=demolished";

type TradePage = (from: number, to: number, skip?: number) => Promise<any[]>;

/** Page backwards by execution time, keeping the boundary millisecond on both pages. */
async function collectTrades(trades: Map<string, any>, startTime: number, endTime: number, pageSize: number, getPage: TradePage) {
  const readPage = async (from: number, to: number, skip?: number) => {
    const page = await getPage(from, to, skip);
    for (const trade of page) {
      const time = Number(trade.executedAt);
      if (!trade.tradeId || !Number.isSafeInteger(time) || time < from || time > to) {
        throw new Error(`Injective: invalid trade ${trade.tradeId} in ${from}–${to}`);
      }
      trades.set(trade.tradeId, trade);
    }
    return page;
  };
  while (endTime >= startTime) {
    const page = await readPage(startTime, endTime);
    if (page.length < pageSize) break;
    const oldest = Math.min(...page.map(trade => Number(trade.executedAt)));
    if (oldest < endTime) {
      endTime = oldest;
      continue;
    }
    // Offset paging is only needed when a full page falls in one millisecond.
    for (let skip = pageSize; ; skip += pageSize) {
      const previousSize = trades.size;
      if ((await readPage(oldest, oldest, skip)).length < pageSize) break;
      if (trades.size === previousSize) throw new Error(`Injective: trade paging stalled at ${oldest}`);
    }
    endTime = oldest - 1;
  }
}

/**
 * Every fill of a Helix order (Helix's fee recipient) in the fetch window, per tradeId. The indexer's skip paging loses
 * and repeats rows on busy markets (INJ/USDC on 2026-10-25: 29 of 6,760 fills lost and 29 repeated), so page backwards
 * on executedAt instead and dedupe by tradeId.
 */
async function fetchHelixTrades(api: string, options: FetchOptions) {
  const { markets }: any = await httpGet(`${api}/v1/markets?${MARKET_STATUSES}`);
  const startTime = options.startTimestamp * 1000;
  const endTime = options.endTimestamp * 1000 - 1;
  const trades = new Map<string, any>();
  for (let i = 0; i < markets.length; i += MARKETS_PER_REQUEST) {
    const marketIds = markets.slice(i, i + MARKETS_PER_REQUEST).map((market: any) => `marketIds=${market.marketId}`).join("&");
    await collectTrades(trades, startTime, endTime, TRADES_PAGE_SIZE, async (from, to, skip = 0) => {
      const { trades: page = [] }: any = await httpGet(`${api}/v2/trades?${marketIds}&feeRecipient=${HELIX_FEE_RECIPIENT}&startTime=${from}&endTime=${to}&limit=${TRADES_PAGE_SIZE}&skip=${skip}`);
      return page;
    });
  }
  return { markets, trades: [...trades.values()] };
}

async function fetchHelixDerivativeTrades(options: FetchOptions) {
  const { trades } = await fetchHelixTrades(INJECTIVE_DERIVATIVE_API, options);
  let volume = 0;
  let fees = 0;
  for (const trade of trades) {
    volume += Number(trade.positionDelta.executionPrice) * Number(trade.positionDelta.executionQuantity) / 10 ** USD_QUOTE_DECIMALS;
    // negative fees are maker rebates paid out of taker fees, not fees collected
    fees += Math.max(Number(trade.fee), 0) / 10 ** USD_QUOTE_DECIMALS;
  }
  return { volume, fees };
}

// USD stablecoin quote denoms coins.llama.fi has no injective price for, with their decimals. Fills in any other quote
// (INJ, USDT, wETH, ATOM, ...) are priced from the quote denom.
const INJECTIVE_USD_QUOTES: Record<string, number> = {
  "erc20:0xa00C59fF5a080D2b954d0c75e46E22a0c371235a": 6, // USDC
  "ibc/2CBC2EA121AE42563B08028466F37B600F2D7D4282342DE938283CC3FB2BC00E": 6, // USDCnb
  "peggy0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48": 6, // USDC (legacy peggy)
  "factory/inj14ejqjyq8um4p3xfqj74yld5waqljf88f9eneuk/inj1q6zlut7gtkzknkk773jecujwsdkgq882akqksk": 6, // USDCet
  "factory/inj1n636d9gzrqggdk66n2f97th0x8yuhfrtx520e7/ausd": 6, // AUSD
};

/** Sum each match once, in its market's quote token, for the requested UTC day. */
async function fetchDailyTradeVolume(kind: "spot" | "derivative", options: FetchOptions) {
  const startTime = Date.parse(options.dateString);
  const endTime = startTime + 86_400_000 - 1;
  if (endTime >= Date.now()) throw new Error(`Injective: ${options.dateString} UTC has not ended`);

  const api = kind === "spot" ? INJECTIVE_SPOT_API : INJECTIVE_DERIVATIVE_API;
  // Retry once after a short pause so a transient failure can recover without multiplying indexer load.
  const getHistory = (path: string) => retry(
    () => httpGet(`${api}${path}`, { timeout: HISTORY_TIMEOUT_MS }),
    { retries: 1, minTimeout: 1000 },
  );
  const { markets }: any = await getHistory(`/v1/markets?${MARKET_STATUSES}`);
  if (!Array.isArray(markets) || !markets.length) throw new Error(`Injective: missing ${kind} markets`);
  const quoteDenoms = new Map<string, string>(markets.map(market => [market.marketId, market.quoteDenom]));
  const marketIds = [...quoteDenoms.keys()];
  // Spot accepts all markets in one search. Derivatives requires a market filter.
  const batches = kind === "spot" ? [[]] : Array.from({ length: Math.ceil(marketIds.length / HISTORY_MARKETS_PER_REQUEST) }, (_, i) =>
    marketIds.slice(i * HISTORY_MARKETS_PER_REQUEST, (i + 1) * HISTORY_MARKETS_PER_REQUEST));
  const dailyVolume = options.createBalances();
  let tradeCount = 0;
  // Fetch one market batch at a time to limit concurrent requests to the public indexer.
  for (const batch of batches) {
    const requestedMarkets = new Set(batch);
    const marketFilter = batch.map(market => `&marketIds=${market}`).join("");
    const trades = new Map<string, any>();
    await collectTrades(trades, startTime, endTime, HISTORY_PAGE_SIZE, async (from, to, skip = 0) => {
      const res: any = await getHistory(`/v2/trades?executionSide=taker&startTime=${from}&endTime=${to}&limit=${HISTORY_PAGE_SIZE}&skip=${skip}${marketFilter}`);
      if (Array.isArray(res?.trades)) return res.trades;
      if (res?.trades === undefined && res?.paging?.total === 0) return [];
      throw new Error(`Injective: invalid ${kind} trade response for ${options.dateString}`);
    });
    tradeCount += trades.size;
    for (const trade of trades.values()) {
      const quoteDenom = quoteDenoms.get(trade.marketId);
      if (!quoteDenom || trade.executionSide !== "taker" || (batch.length && !requestedMarkets.has(trade.marketId))) {
        throw new Error(`Injective: unexpected ${kind} trade ${trade.tradeId}`);
      }
      if (kind === "derivative" && trade.isLiquidation) continue;
      const notional = kind === "spot"
        ? Number(trade.price.price) * Number(trade.price.quantity)
        : Number(trade.positionDelta.executionPrice) * Number(trade.positionDelta.executionQuantity);
      if (!Number.isFinite(notional) || notional < 0) throw new Error(`Injective: invalid notional for trade ${trade.tradeId}`);
      const usdDecimals = INJECTIVE_USD_QUOTES[quoteDenom];
      if (usdDecimals !== undefined) dailyVolume.addUSDValue(notional / 10 ** usdDecimals);
      else dailyVolume.add(quoteDenom, notional);
    }
  }
  if (!tradeCount) throw new Error(`Injective: no ${kind} fills for ${options.dateString}`);
  return dailyVolume;
}

async function fetchHelixSpot(options: FetchOptions) {
  const { markets, trades } = await fetchHelixTrades(INJECTIVE_SPOT_API, options);
  const quoteDenoms: Record<string, string> = Object.fromEntries(markets.map((market: any) => [market.marketId, market.quoteDenom]));
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  for (const trade of trades) {
    const quoteDenom = quoteDenoms[trade.marketId];
    if (!quoteDenom) throw new Error(`Helix spot: trade ${trade.tradeId} is on unknown market ${trade.marketId}`);
    // price is quote base units per base base unit, quantity and fee are base units
    const notional = Number(trade.price.price) * Number(trade.price.quantity);
    // negative fees are maker rebates paid out of taker fees, not fees collected
    const fee = Math.max(Number(trade.fee), 0);
    const usdDecimals = INJECTIVE_USD_QUOTES[quoteDenom];
    if (usdDecimals !== undefined) {
      dailyVolume.addUSDValue(notional / 10 ** usdDecimals);
      dailyFees.addUSDValue(fee / 10 ** usdDecimals, "Spot Trading Fees");
    } else {
      dailyVolume.add(quoteDenom, notional);
      dailyFees.add(quoteDenom, fee, "Spot Trading Fees");
    }
  }
  return { dailyVolume, dailyFees };
}

const helixSpotVolume: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch: async (options: FetchOptions) => ({ dailyVolume: (await fetchHelixSpot(options)).dailyVolume }),
  start: "2022-09-06",
  chains: [CHAIN.INJECTIVE],
  doublecounted: true,
  methodology: {
    Volume: "Notional of every fill of a Helix spot order (orders carrying Helix's fee recipient), maker and taker, from the Injective indexer.",
  },
};

const helixSpotFees: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch: async (options: FetchOptions) => {
    const { dailyFees } = await fetchHelixSpot(options);
    return { dailyFees, dailyRevenue: dailyFees, dailyHoldersRevenue: dailyFees };
  },
  start: "2022-09-06",
  chains: [CHAIN.INJECTIVE],
  doublecounted: true,
  methodology: {
    Fees: "Trading fees on Injective spot orders placed through Helix (orders carrying Helix's fee recipient), from the Injective indexer.",
    Revenue: "100% of Helix spot exchange fees enter the Injective auction and are burned for INJ.",
    HoldersRevenue: "100% of Helix spot exchange fees burned for INJ via the Injective auction (benefits INJ holders).",
  },
  breakdownMethodology: {
    Fees: {
      "Spot Trading Fees": "Fees charged on maker and taker fills of Helix spot orders; maker rebates (negative fees) are not counted.",
    },
    Revenue: {
      "Spot Trading Fees": "All Helix spot exchange fees flow to the Injective burn auction.",
    },
    HoldersRevenue: {
      "Spot Trading Fees": "All Helix spot exchange fees flow to the Injective burn auction (INJ burn benefits holders).",
    },
  },
};

const helixPerpVolume: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch: async (options: FetchOptions) => {
    const { volume } = await fetchHelixDerivativeTrades(options);
    return { dailyVolume: volume };
  },
  start: "2022-09-06",
  chains: [CHAIN.INJECTIVE],
  doublecounted: true,
};

const helixPerpFees: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch: async (options: FetchOptions) => {
    const { fees } = await fetchHelixDerivativeTrades(options);
    const dailyFees = options.createBalances();
    dailyFees.addUSDValue(fees, "Derivative Trading Fees");
    return { dailyFees, dailyRevenue: dailyFees, dailyHoldersRevenue: dailyFees };
  },
  start: "2022-09-06",
  chains: [CHAIN.INJECTIVE],
  doublecounted: true,
  methodology: {
    Fees: "Trading fees on Injective derivative orders placed through Helix (orders carrying Helix's fee recipient), from the Injective indexer.",
    Revenue: "100% of Helix derivative exchange fees enter the Injective auction and are burned for INJ.",
    HoldersRevenue: "100% of Helix derivative exchange fees burned for INJ via the Injective auction (benefits INJ holders).",
  },
  breakdownMethodology: {
    Fees: {
      "Derivative Trading Fees": "Fees charged on maker and taker fills of Helix derivative orders; maker rebates (negative fees) are not counted.",
    },
    Revenue: {
      "Derivative Trading Fees": "All Helix derivative exchange fees flow to the Injective burn auction.",
    },
    HoldersRevenue: {
      "Derivative Trading Fees": "All Helix derivative exchange fees flow to the Injective burn auction (INJ burn benefits holders).",
    },
  },
};

const volumeConfigs: Record<string, VolumeConfig> = {
  "injective-spot": {
    endpoint: "injective_spot_volume",
    tradeHistory: "spot",
    start: "2021-07-17",
    methodology: { Volume: "Spot trade notional from BigQuery or the Injective trade indexer's taker fills for the requested UTC day." },
  },
  "injective-derivatives": {
    endpoint: "injective_derivative_volume",
    tradeHistory: "derivative",
    start: "2021-07-17",
    methodology: { Volume: "Derivative trade notional from BigQuery or the Injective trade indexer's taker fills for the requested UTC day, excluding liquidations." },
  },
  "truecurrent": {
    endpoint: "truecurrent_derivative_volume",
    start: "2026-05-15",
    doublecounted: true,
    methodology: {
      Volume: "Notional volume of all trades on Truecurrent interface (built on Injective DEX)",
    },
  },
};

const feesConfigs: Record<string, FeesConfig> = {
  "truecurrent": {
    endpoint: "truecurrent_fees",
    feesLabel: "Derivative Trading Fees",
    start: "2026-05-15",
    doublecounted: true,
    methodology: {
      Fees: "Trading fees on Truecurrent derivative markets on Injective.",
      Revenue: "100% of Truecurrent exchange fees enter the Injective auction and are burned for INJ.",
      HoldersRevenue: "100% of Truecurrent exchange fees burned for INJ via the Injective auction (benefits INJ holders).",
    },
    breakdownMethodology: {
      Fees: {
        "Derivative Trading Fees": "Exchange fees on Truecurrent derivative markets.",
      },
      Revenue: {
        "Derivative Trading Fees": "All Truecurrent exchange fees flow to the Injective burn auction.",
      },
      HoldersRevenue: {
        "Derivative Trading Fees": "All Truecurrent exchange fees flow to the Injective burn auction (INJ burn benefits holders).",
      },
    },
  },
};

const volumeProtocols: Record<string, SimpleAdapter> = { "helix-helix": helixSpotVolume, "helix-helix-perp": helixPerpVolume };
for (const [name, config] of Object.entries(volumeConfigs)) {
  volumeProtocols[name] = createVolumeAdapter(config);
}

const feesProtocols: Record<string, SimpleAdapter> = { "helix-helix": helixSpotFees, "helix-helix-perp": helixPerpFees };
for (const [name, config] of Object.entries(feesConfigs)) {
  feesProtocols[name] = createFeesAdapter(config);
}

const { protocolList, getAdapter } = createFactoryExports(volumeProtocols);
export { protocolList, getAdapter };

export const fees = createFactoryExports(feesProtocols);
