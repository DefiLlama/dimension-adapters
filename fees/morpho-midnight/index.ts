import { FetchOptions, FetchV2, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { httpGet } from "../../utils/fetchURL";
import { getConfig } from "../../helpers/cache";

// Morpho Midnight is a fixed-rate, zero-coupon, orderbook lending protocol (distinct from the
// floating-rate Morpho Blue adapter in fees/morpho). Lenders buy `credit`, borrowers sell `debt
// units`; 1 unit settles for 1 loan token at maturity. Every trade is executed via `take` and is
// fully described by three fields of the Take event:
//   units        - face value traded (repaid at maturity)
//   buyerAssets  - loan tokens the lender (buyer) pays now
//   sellerAssets - loan tokens the borrower (seller) receives now
// From these the whole fee decomposition is exact (see Midnight.sol: on every take
// `claimableSettlementFee[loanToken] += buyerAssets - sellerAssets`):
//   borrower interest   = units - sellerAssets   (face value minus what the borrower received;
//                         booked on the new-debt share of units, see fetch)
//   settlement fee      = buyerAssets - sellerAssets  (taker-paid spread kept by the protocol)
//   continuous fee      = buyerPendingFeeIncrease - sellerPendingFeeDecrease
//                         (fee committed on the buyer's credit minus the seller's cancelled commitment)
//   lender net yield    = interest - settlement fee - continuous fee
//
// Recognition: the interest of a zero-coupon trade is locked in at execution, so it is recognized
// upfront on the trade day (the same daily-getLogs shape the Morpho Blue adapter uses for
// AccrueInterest). Both protocol fees are 0 on every market at launch, but are computed generically
// so Revenue auto-populates if Morpho enables them later.

interface MidnightConfig {
  chainId: number;
  midnight: string;
  fromBlock: number;
  start: string;
}

const MidnightConfigs: Record<string, MidnightConfig> = {
  [CHAIN.BASE]: {
    chainId: 8453,
    midnight: "0xAdedD8ab6dE832766Fedf0FaC4992E5C4D3EA18A",
    fromBlock: 48286884,
    start: "2026-07-06",
  },
  [CHAIN.ETHEREUM]: {
    chainId: 1,
    midnight: "0x471686c42792F93528B000beF54bC10E3aa2045f",
    fromBlock: 25798183,
    start: "2026-08-20",
  },
  [CHAIN.ARBITRUM]: {
    chainId: 42161,
    midnight: "0xD2bBF921881c5BeF86D6181EaEd3da7c4661ccfE",
    fromBlock: 523873663,
    start: "2026-11-13",
  },
  [CHAIN.ARC]: {
    chainId: 5042,
    midnight: "0x208786922BE56fDE2D1Fa60e6b9eC5D723e8d7b0",
    fromBlock: 20320779,
    start: "2026-09-11",
  },
  [CHAIN.ROBINHOOD]: {
    chainId: 4663,
    midnight: "0x6120765Ba5336150BbdDdD0Cd9108B5bFD369632",
    fromBlock: 65366296,
    start: "2026-09-17",
  },
  [CHAIN.TEMPO]: {
    chainId: 4217,
    midnight: "0x31Ff800b0FA4AA42071d4ae9D0392e84f256D83D",
    fromBlock: 42413205,
    start: "2026-10-03",
  },
};

// Dated surgical exclusions, same shape as fees/morpho.
const blacklistedMarketIds: Record<string, Array<{ from: string; id: string }>> = {};
// Undated trust overrides; treated as listed for the size check.
const trustedMarketIds: Record<string, Array<string>> = {};

const YEAR = BigInt(365 * 24 * 60 * 60);
// 100% APR; tenor is measured from the window start and capped at one year.
const MAX_TAKE_APR_INTEREST_USD = 1000;
// Per-fetch-window alarm: per-chain USD cap on unlisted new-debt interest, above stored unlisted history.
const MAX_UNLISTED_INTEREST_USD: Record<string, number> = {
  [CHAIN.ETHEREUM]: 20000,
  [CHAIN.BASE]: 2000,
  [CHAIN.ARBITRUM]: 2000,
  [CHAIN.ARC]: 2000,
  [CHAIN.ROBINHOOD]: 2000,
  [CHAIN.TEMPO]: 2000,
};

const eventAbis = {
  marketCreated:
    "event MarketCreated((uint256 chainId,address midnight,address loanToken,(address token,uint256 lltv,uint256 liquidationCursor,address oracle)[] collateralParams,uint256 maturity,uint256 rcfThreshold,address enterGate,address liquidatorGate) market,bytes32 indexed id_)",
  take: "event Take(address caller,bytes32 offerHash,bytes32 indexed id_,bool offerIsBuy,address indexed maker,bytes32 group,address ratifier,bytes ratifierData,uint256 units,address indexed taker,uint256 buyerAssets,uint256 sellerAssets,uint256 consumed,uint256 buyerPendingFeeIncrease,uint256 sellerPendingFeeDecrease,int256 totalUnitsDelta,address receiver,address payer)",
};

const MORPHO_API = "https://api.morpho.org/v0/midnight";

const methodology = {
  Fees: "Fixed-rate interest borrowers pay on new loans in every Midnight market, including unlisted markets (face value repaid at maturity minus the amount borrowed), counted in full on the day the loan is made; resales of existing loans and early repayments add none.",
  Revenue: "Morpho's settlement fee on every trade plus its continuous fee on lender credit; both are currently 0.",
  ProtocolRevenue: "All revenue goes to Morpho: the settlement fee on every trade plus the continuous fee on lender credit; both are currently 0.",
  SupplySideRevenue: "Interest earned by lenders: borrower interest minus Morpho's settlement and continuous fees.",
}

const breakdownMethodology = {
  Fees: {
    [METRIC.BORROW_INTEREST]: "Interest borrowers pay on new loans in every Midnight market, including unlisted markets (face value minus the amount borrowed), counted on the day the loan is made; resales and early repayments add none.",
  },
  Revenue: {
    [METRIC.PROTOCOL_FEES]: "Settlement fee on every trade plus the continuous fee on lender credit; currently 0.",
  },
  ProtocolRevenue: {
    [METRIC.PROTOCOL_FEES]: "Settlement fee on every trade plus the continuous fee on lender credit, kept by Morpho; currently 0.",
  },
  SupplySideRevenue: {
    [METRIC.BORROW_INTEREST]: "Borrower interest minus Morpho's settlement and continuous fees, earned by lenders.",
  },
}

const isBytes32MarketId = (id: unknown): id is string =>
  typeof id === "string" && /^0x[0-9a-fA-F]{64}$/.test(id);

// Current Morpho listed set, used only to mark trusted markets.
async function getListedMarketIds(chainId: number): Promise<Set<string>> {
  const marketIds = await getConfig(`morpho-midnight/markets-${chainId}`, undefined, {
    fetcher: async () => {
      const ids = new Set<string>();
      const seenCursors = new Set<string>();
      let cursor: string | undefined;
      do {
        const query = new URLSearchParams({ chain_ids: String(chainId), listed: "true", limit: "100" });
        if (cursor) query.set("cursor", cursor);
        const body = await httpGet(`${MORPHO_API}/markets?${query}`, { headers: { accept: "application/json" } });
        if (!Array.isArray(body.data)) throw new Error("Morpho Midnight listed markets feed is malformed");
        for (const market of body.data) {
          const id = market?.market_id;
          if (!isBytes32MarketId(id)) throw new Error("Morpho Midnight listed markets feed returned a row without market_id");
          ids.add(id.toLowerCase());
        }
        cursor = body.cursor ?? undefined;
        if (cursor && seenCursors.has(cursor)) throw new Error("Morpho Midnight API returned a repeated cursor");
        if (cursor) seenCursors.add(cursor);
      } while (cursor);
      return Array.from(ids);
    },
  });
  if (!Array.isArray(marketIds)) throw new Error("Morpho Midnight listed markets config is unavailable");
  if (marketIds.some((id: unknown) => !isBytes32MarketId(id)))
    throw new Error("Morpho Midnight listed markets feed returned a row without market_id");
  return new Set(marketIds);
}

// Maps each created market id to its loan token and maturity, enumerated purely from MarketCreated logs.
async function getCreatedMarkets(options: FetchOptions): Promise<Map<string, { loanToken: string; maturity: bigint }>> {
  const { midnight, fromBlock } = MidnightConfigs[options.chain];
  const logs = await options.getLogs({
    target: midnight,
    eventAbi: eventAbis.marketCreated,
    fromBlock,
    cacheInCloud: true,
  });
  const markets = new Map<string, { loanToken: string; maturity: bigint }>();
  for (const log of logs) {
    markets.set(String(log.id_).toLowerCase(), {
      loanToken: log.market.loanToken,
      maturity: BigInt(log.market.maturity),
    });
  }
  return markets;
}

const fetch: FetchV2 = async (options: FetchOptions) => {
  const cfg = MidnightConfigs[options.chain];
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const [markets, listedIds, takes] = await Promise.all([
    getCreatedMarkets(options),
    getListedMarketIds(cfg.chainId),
    options.getLogs({ target: cfg.midnight, eventAbi: eventAbis.take }),
  ]);
  const blacklistedIds = new Set(
    blacklistedMarketIds[options.chain]?.filter(item => item.from <= options.dateString).map(item => item.id.toLowerCase()) ?? [],
  );
  const trustedIds = new Set(
    (trustedMarketIds[options.chain] ?? []).map(id => id.toLowerCase()),
  );
  const windowStart = BigInt(options.fromTimestamp);
  const highRateInterest: Record<string, { token: string; amount: bigint }> = {};
  const unlistedInterest = options.createBalances();
  const unlistedByMarket: Record<string, { token: string; amount: bigint }> = {};

  for (const take of takes) {
    const id = String(take.id_).toLowerCase();
    if (blacklistedIds.has(id)) continue;
    const market = markets.get(id);
    if (!market) continue;

    const units = BigInt(take.units);
    const buyerAssets = BigInt(take.buyerAssets);
    const sellerAssets = BigInt(take.sellerAssets);

    // Borrower interest: fixed-rate discount locked in at the trade, booked only on the share of
    // units that is new debt. totalUnitsDelta = seller debt increase - buyer debt decrease, so a
    // take that moves existing credit or debt (0) or repays debt early (< 0) books nothing: its
    // interest was already booked when that debt was originated.
    const totalUnitsDelta = BigInt(take.totalUnitsDelta);
    const newUnits = totalUnitsDelta > 0n ? totalUnitsDelta : 0n;
    const interest = units > 0n ? (units - sellerAssets) * newUnits / units : 0n;
    if (newUnits > 0n && units > sellerAssets) {
      const tradeInterest = units - sellerAssets;
      let remaining = market.maturity > windowStart ? market.maturity - windowStart : 0n;
      if (remaining > YEAR) remaining = YEAR;
      const highApr = sellerAssets === 0n || remaining === 0n
        || tradeInterest * YEAR > sellerAssets * remaining;
      if (highApr) {
        const prev = highRateInterest[id]?.amount ?? 0n;
        highRateInterest[id] = { token: market.loanToken, amount: prev + interest };
      }
      if (!listedIds.has(id) && !trustedIds.has(id)) {
        unlistedInterest.add(market.loanToken, interest);
        const prev = unlistedByMarket[id]?.amount ?? 0n;
        unlistedByMarket[id] = { token: market.loanToken, amount: prev + interest };
      }
    }
    // Protocol revenue realized at the trade: settlement-fee spread plus the continuous fee the buyer
    // commits net of the seller's cancelled commitment (0 when negative, like early repayments above).
    // Both are 0 while the fees are disabled.
    const netPendingFee = BigInt(take.buyerPendingFeeIncrease) - BigInt(take.sellerPendingFeeDecrease);
    const continuousFee = netPendingFee > 0n ? netPendingFee : 0n;
    const protocolRevenue = (buyerAssets - sellerAssets) + continuousFee;

    dailyFees.add(market.loanToken, interest, METRIC.BORROW_INTEREST);
    dailyRevenue.add(market.loanToken, protocolRevenue, METRIC.PROTOCOL_FEES);
    dailySupplySideRevenue.add(market.loanToken, interest - protocolRevenue, METRIC.BORROW_INTEREST);
  }

  const brokenMarkets: Array<string> = [];
  for (const [id, row] of Object.entries(highRateInterest)) {
    const balances = options.createBalances();
    balances.add(row.token, row.amount);
    const usd = await balances.getUSDValue();
    if (usd > MAX_TAKE_APR_INTEREST_USD) brokenMarkets.push(`${id} ($${Math.round(usd)})`);
  }
  if (brokenMarkets.length)
    throw new Error(`morpho-midnight ${options.chain}: new-debt Take failed the rate sanity check in ${brokenMarkets.join(', ')}, check the market and add it to blacklistedMarketIds`);

  const unlistedUsd = await unlistedInterest.getUSDValue();
  const unlistedCap = MAX_UNLISTED_INTEREST_USD[options.chain];
  if (unlistedCap == null) throw new Error(`morpho-midnight ${options.chain}: missing unlisted interest cap`);
  if (unlistedUsd > unlistedCap) {
    const ranked: Array<{ id: string; usd: number }> = [];
    for (const [id, row] of Object.entries(unlistedByMarket)) {
      const balances = options.createBalances();
      balances.add(row.token, row.amount);
      ranked.push({ id, usd: await balances.getUSDValue() });
    }
    ranked.sort((a, b) => b.usd - a.usd);
    const top = ranked.slice(0, 2).map(row => `${row.id} ($${Math.round(row.usd)})`).join(', ');
    throw new Error(`morpho-midnight ${options.chain}: unlisted new-debt interest $${Math.round(unlistedUsd)} is above the window cap in ${top}; verify the market; if genuine add it to trustedMarketIds, otherwise to blacklistedMarketIds`);
  }

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  methodology,
  breakdownMethodology,
  fetch,
  adapter: MidnightConfigs,
};

export default adapter;
