import ADDRESSES from "../../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import fetchURL from "../../utils/fetchURL";

// Deflationary USD (DUSD) on Solana: https://dusd.fun
// DUSD Mint: B8RHrVBxSjBGKqAbn1tXo6CWjvt5jFkkqjbCZtuDpump (6 decimals)
// Immutable Burn Protocol Program (upgrade authority revoked): 6gEeY5c75itbSwtBVszzqnvvAi2vNScMf6fN5YETvAWm
// Program-controlled Treasury PDA (seed "treasury", bump 254): HDwArc1qjz8AQt6J2fDcqoBc3MCxWh5whGYusnBxr3di
// Treasury PDA DUSD ATA (source of all Burn Protocol SPL burns): EycdnyeQjfoSvbTEhsA8oGNfDhAmMDg3KUSAGVgrLr89
const DUSD_MINT = "B8RHrVBxSjBGKqAbn1tXo6CWjvt5jFkkqjbCZtuDpump";
const SOL_MINT = ADDRESSES.solana.SOL;

const API_BASE = "https://dusd.fun";
const BURN_PROTOCOL_START = "2026-10-15";

const MARKETS_TRADING_FEES_LABEL = METRIC.TRADING_FEES;
const CREATOR_FEES_LABEL = "Creator Routing Fees";
const MARKET_BOOST_LABEL = "Market Boost Pool";
const METEORA_FEES_LABEL = "Protocol Fees To Meteora";
const PROTOCOL_FEES_LABEL = "DUSD Markets Protocol Fees";
const LEGACY_MARKETS_BURN_LABEL = "Legacy Markets Direct DUSD Burn";
const LAUNCH_FEES_LABEL = "Market Launch Fees";
const LAUNCH_OPS_FEE_LABEL = "Market Launch Operations Fee";
const LAUNCH_BURN_FEE_LABEL = "Market Launch Burn Fee";
const BURN_PROTOCOL_LABEL = "Pump Creator Fee DUSD Buyback & Burn";

interface ProtocolBurnDay {
  day: string;
  txCount: number;
  burnedRaw: string;
}

interface ProtocolBurnsResponse {
  latestIndexedTimestamp: number | null;
  days: ProtocolBurnDay[];
}

interface MarketsFeeDay {
  day: string;
  tradeCount: number;
  creatorAllocationRaw: string;
  marketBoostAllocatedRaw: string;
  protocolFeeRaw: string;
  meteoraFeeRaw: string;
  directBurnAllocatedRaw: string;
  launchCount: number;
  launchBurnLamports: string;
  launchOpsLamports: string;
}

interface MarketsFeesResponse {
  latestIndexedTimestamp: number | null;
  days: MarketsFeeDay[];
}

const parseNonNegativeRaw = (raw: string, field: string, day: string): number => {
  const val = Number(raw);
  if (!Number.isFinite(val) || val < 0) {
    throw new Error(`Invalid ${field} value (${raw}) for ${day}`);
  }
  return val;
};

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyUserFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const dayEnd = options.startOfDay + 86400;

  // 1. DUSD Burn Protocol: actual on-chain SPL burns executed from the immutable treasury PDA's
  // DUSD ATA (EycdnyeQjfoSvbTEhsA8oGNfDhAmMDg3KUSAGVgrLr89) funded by PumpSwap creator fees.
  // Separate from the Markets launch burn wallet (FmWYd7...faQv), so launch burn SOL is never double-counted.
  const burnsRes: ProtocolBurnsResponse = await fetchURL(`${API_BASE}/api/burns/protocol/daily`);
  if (!burnsRes || !Array.isArray(burnsRes.days)) {
    throw new Error(`Invalid response from DUSD Burn Protocol daily API for ${options.dateString}`);
  }
  if (
    options.dateString >= BURN_PROTOCOL_START &&
    (typeof burnsRes.latestIndexedTimestamp !== "number" ||
      !Number.isFinite(burnsRes.latestIndexedTimestamp) ||
      burnsRes.latestIndexedTimestamp < dayEnd)
  ) {
    throw new Error(
      `DUSD Burn Protocol indexer has not yet indexed past ${options.dateString} (latest=${burnsRes.latestIndexedTimestamp})`
    );
  }

  const burnRow = burnsRes.days.find((d) => d.day === options.dateString);
  if (burnRow) {
    const burnRaw = parseNonNegativeRaw(burnRow.burnedRaw, "burnedRaw", options.dateString);
    if (burnRaw > 0) {
      dailyFees.add(DUSD_MINT, burnRaw, BURN_PROTOCOL_LABEL);
      dailyUserFees.add(DUSD_MINT, burnRaw, BURN_PROTOCOL_LABEL);
      dailyRevenue.add(DUSD_MINT, burnRaw, BURN_PROTOCOL_LABEL);
      dailyHoldersRevenue.add(DUSD_MINT, burnRaw, BURN_PROTOCOL_LABEL);
    }
  }

  // 2. DUSD Markets: actual per-fill charged trading fees + actual 0.05 SOL launch fees
  // (0.04 SOL Markets burn wallet + 0.01 SOL Markets operations) aggregated per UTC day from
  // the on-chain indexed trade and launch records.
  const marketsRes: MarketsFeesResponse = await fetchURL(`${API_BASE}/api/launchpad/fees/daily`);
  if (!marketsRes || !Array.isArray(marketsRes.days)) {
    throw new Error(`Invalid response from DUSD Markets daily fees API for ${options.dateString}`);
  }
  if (
    typeof marketsRes.latestIndexedTimestamp !== "number" ||
    !Number.isFinite(marketsRes.latestIndexedTimestamp) ||
    marketsRes.latestIndexedTimestamp < dayEnd
  ) {
    throw new Error(
      `DUSD Markets indexer has not yet indexed past ${options.dateString} (latest=${marketsRes.latestIndexedTimestamp})`
    );
  }

  const marketRow = marketsRes.days.find((d) => d.day === options.dateString);
  if (marketRow) {
    const creatorRaw = parseNonNegativeRaw(marketRow.creatorAllocationRaw, "creatorAllocationRaw", options.dateString);
    const boostRaw = parseNonNegativeRaw(marketRow.marketBoostAllocatedRaw, "marketBoostAllocatedRaw", options.dateString);
    const protocolRaw = parseNonNegativeRaw(marketRow.protocolFeeRaw, "protocolFeeRaw", options.dateString);
    const meteoraRaw = parseNonNegativeRaw(marketRow.meteoraFeeRaw, "meteoraFeeRaw", options.dateString);
    const legacyBurnRaw = parseNonNegativeRaw(
      marketRow.directBurnAllocatedRaw,
      "directBurnAllocatedRaw",
      options.dateString
    );

    const grossTradingFeeRaw = creatorRaw + boostRaw + protocolRaw + meteoraRaw + legacyBurnRaw;
    if (grossTradingFeeRaw > 0) {
      dailyFees.add(DUSD_MINT, grossTradingFeeRaw, MARKETS_TRADING_FEES_LABEL);
      dailyUserFees.add(DUSD_MINT, grossTradingFeeRaw, MARKETS_TRADING_FEES_LABEL);

      if (creatorRaw > 0) dailySupplySideRevenue.add(DUSD_MINT, creatorRaw, CREATOR_FEES_LABEL);
      if (boostRaw > 0) dailySupplySideRevenue.add(DUSD_MINT, boostRaw, MARKET_BOOST_LABEL);
      if (meteoraRaw > 0) dailySupplySideRevenue.add(DUSD_MINT, meteoraRaw, METEORA_FEES_LABEL);

      if (protocolRaw > 0) {
        dailyRevenue.add(DUSD_MINT, protocolRaw, PROTOCOL_FEES_LABEL);
        dailyProtocolRevenue.add(DUSD_MINT, protocolRaw, PROTOCOL_FEES_LABEL);
      }
      if (legacyBurnRaw > 0) {
        dailyRevenue.add(DUSD_MINT, legacyBurnRaw, LEGACY_MARKETS_BURN_LABEL);
        dailyHoldersRevenue.add(DUSD_MINT, legacyBurnRaw, LEGACY_MARKETS_BURN_LABEL);
      }
    }

    const launchBurnLamports = parseNonNegativeRaw(
      marketRow.launchBurnLamports,
      "launchBurnLamports",
      options.dateString
    );
    const launchOpsLamports = parseNonNegativeRaw(
      marketRow.launchOpsLamports,
      "launchOpsLamports",
      options.dateString
    );
    const totalLaunchLamports = launchBurnLamports + launchOpsLamports;

    if (totalLaunchLamports > 0) {
      dailyFees.add(SOL_MINT, totalLaunchLamports, LAUNCH_FEES_LABEL);
      dailyUserFees.add(SOL_MINT, totalLaunchLamports, LAUNCH_FEES_LABEL);

      if (launchOpsLamports > 0) {
        dailyRevenue.add(SOL_MINT, launchOpsLamports, LAUNCH_OPS_FEE_LABEL);
        dailyProtocolRevenue.add(SOL_MINT, launchOpsLamports, LAUNCH_OPS_FEE_LABEL);
      }
      if (launchBurnLamports > 0) {
        dailyRevenue.add(SOL_MINT, launchBurnLamports, LAUNCH_BURN_FEE_LABEL);
        dailyHoldersRevenue.add(SOL_MINT, launchBurnLamports, LAUNCH_BURN_FEE_LABEL);
      }
    }
  }

  return {
    dailyFees,
    dailyUserFees,
    dailyRevenue,
    dailyProtocolRevenue,
    dailyHoldersRevenue,
    dailySupplySideRevenue,
  };
};

const methodology = {
  Fees: "Actual per-fill 1.00% trading fees and 0.05 SOL market-launch fees charged on DUSD Markets (Meteora DBC and DAMM v2 pools quoted in DUSD), plus actual PumpSwap creator fees executed into permanent DUSD burns by the immutable DUSD Burn Protocol (6gEeY5c75itbSwtBVszzqnvvAi2vNScMf6fN5YETvAWm).",
  Revenue: "DUSD Markets 0.10% protocol trading fee, 0.05 SOL launch fees (0.01 SOL operations + 0.04 SOL Markets burn wallet), legacy Markets direct DUSD burn allocation (prior to 2026-10-31), and 100% of PumpSwap creator-fee DUSD buybacks executed by the immutable Burn Protocol.",
  ProtocolRevenue: "Actual per-fill 0.10% DUSD Markets protocol fee (excluding any Meteora referral rebate) plus the 0.01 SOL operations share of each 0.05 SOL market-launch fee.",
  HoldersRevenue: "100% of PumpSwap creator-fee DUSD burns executed from the immutable Burn Protocol treasury PDA (EycdnyeQjfoSvbTEhsA8oGNfDhAmMDg3KUSAGVgrLr89), the 0.04 SOL Markets burn-wallet launch fee (counted once at launch and never re-counted in Burn Protocol burns), and legacy Markets direct DUSD burn allocations prior to 2026-10-31.",
  SupplySideRevenue: "Actual per-fill DUSD Markets creator routing allocation (0.60%, or 0.50% prior to 2026-10-31), 0.10% weekly Market Boost buyback pot for launched markets, and 0.20% Meteora protocol fee.",
};

const breakdownMethodology = {
  Fees: {
    [MARKETS_TRADING_FEES_LABEL]: "Actual per-fill 1.00% gross trading fees charged across DUSD Markets bonding-curve and graduated DAMM v2 pools.",
    [LAUNCH_FEES_LABEL]: "Fixed 0.05 SOL launch fee charged per new market created on DUSD Markets (0.04 SOL burn wallet + 0.01 SOL operations).",
    [BURN_PROTOCOL_LABEL]: "Actual on-chain DUSD bought back and burned from the immutable Burn Protocol treasury PDA funded by DUSD PumpSwap creator fees.",
  },
  UserFees: {
    [MARKETS_TRADING_FEES_LABEL]: "Actual per-fill 1.00% trading fees paid by traders on DUSD Markets.",
    [LAUNCH_FEES_LABEL]: "Fixed 0.05 SOL launch fee paid by creators launching tokens on DUSD Markets.",
    [BURN_PROTOCOL_LABEL]: "PumpSwap creator-fee DUSD buybacks and burns funded by DUSD trading activity.",
  },
  Revenue: {
    [PROTOCOL_FEES_LABEL]: "Actual per-fill 0.10% DUSD Markets protocol trading fee.",
    [LAUNCH_OPS_FEE_LABEL]: "0.01 SOL operations share of each 0.05 SOL DUSD Markets launch fee.",
    [LAUNCH_BURN_FEE_LABEL]: "0.04 SOL burn-wallet share of each 0.05 SOL DUSD Markets launch fee (counted once on launch; excluded from Burn Protocol ATA totals).",
    [LEGACY_MARKETS_BURN_LABEL]: "Legacy 0.10% direct DUSD burn share on DUSD Markets trades prior to 2026-10-31 (reallocated to creator routing thereafter).",
    [BURN_PROTOCOL_LABEL]: "100% of immutable Burn Protocol PumpSwap creator-fee DUSD buybacks permanently burned on Solana.",
  },
  ProtocolRevenue: {
    [PROTOCOL_FEES_LABEL]: "Actual per-fill 0.10% DUSD Markets protocol trading fee.",
    [LAUNCH_OPS_FEE_LABEL]: "0.01 SOL operations share of each 0.05 SOL DUSD Markets launch fee.",
  },
  HoldersRevenue: {
    [BURN_PROTOCOL_LABEL]: "DUSD permanently burned on-chain from the immutable Burn Protocol treasury PDA ATA (EycdnyeQjfoSvbTEhsA8oGNfDhAmMDg3KUSAGVgrLr89).",
    [LAUNCH_BURN_FEE_LABEL]: "0.04 SOL dedicated Markets burn-wallet share of each 0.05 SOL launch fee, counted once at launch.",
    [LEGACY_MARKETS_BURN_LABEL]: "Legacy 0.10% direct DUSD burn allocation on DUSD Markets trades prior to 2026-10-31.",
  },
  SupplySideRevenue: {
    [CREATOR_FEES_LABEL]: "Actual per-fill creator routing allocation (0.60%, or 0.50% prior to 2026-10-31) for creator revenue or launched-token buybacks.",
    [MARKET_BOOST_LABEL]: "Actual per-fill 0.10% Market Boost allocation pooled into the weekly buyback for launched tokens.",
    [METEORA_FEES_LABEL]: "Actual per-fill 0.20% Meteora protocol fee across DUSD Markets pools.",
  },
};

const adapter: SimpleAdapter = {
  version: 1,
  chains: [CHAIN.SOLANA],
  start: "2026-09-02",
  fetch,
  methodology,
  breakdownMethodology,
};

export default adapter;
