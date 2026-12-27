import * as sdk from "@defillama/sdk";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import fetchURL from "../../utils/fetchURL";

// Deflationary USD (DUSD) on Solana: https://dusd.fun
// DUSD Mint: B8RHrVBxSjBGKqAbn1tXo6CWjvt5jFkkqjbCZtuDpump (6 decimals)
// Immutable Burn Protocol Program (upgrade authority revoked): 6gEeY5c75itbSwtBVszzqnvvAi2vNScMf6fN5YETvAWm
// Program-controlled Treasury PDA (seed "treasury", bump 254): HDwArc1qjz8AQt6J2fDcqoBc3MCxWh5whGYusnBxr3di
const DUSD_MINT = "B8RHrVBxSjBGKqAbn1tXo6CWjvt5jFkkqjbCZtuDpump";
const DUSD_SCALE = 1e6;

const API_BASE = "https://dusd.fun";

// Base trading fee on DUSD Markets (https://dusd.fun/docs/fees):
// 1.00% (100 bps) gross fee on all bonding-curve (Meteora DBC) and graduated (Meteora DAMM v2) trades:
//   - 0.60% (60% of fee): creator routing (creator revenue or automated launched-token buyback & burn)
//   - 0.10% (10% of fee): weekly Market Boost buyback pot
//   - 0.10% (10% of fee): DUSD Markets protocol fee (protocol revenue)
//   - 0.20% (20% of fee): Meteora protocol fee
const MARKETS_GROSS_FEE_RATE = 0.01;
const CREATOR_SHARE_OF_FEE = 0.60;
const MARKET_BOOST_SHARE_OF_FEE = 0.10;
const PROTOCOL_SHARE_OF_FEE = 0.10;
const METEORA_SHARE_OF_FEE = 0.20;

const MARKETS_TRADING_FEES_LABEL = METRIC.TRADING_FEES;
const CREATOR_FEES_LABEL = "Creator Routing Fees";
const MARKET_BOOST_LABEL = "Market Boost Pool";
const METEORA_FEES_LABEL = "Protocol Fees To Meteora";
const PROTOCOL_FEES_LABEL = "DUSD Markets Protocol Fees";
const BURN_PROTOCOL_LABEL = "Pump Creator Fee DUSD Buyback & Burn";

interface DailyBurnPoint {
  day: string;
  total_ui: number;
  price_usd: number | null;
}

interface DailyBurnsResponse {
  points: DailyBurnPoint[];
}

interface MarketSummary {
  mint: string;
  symbol: string;
  createdAt?: number;
}

interface MarketsResponse {
  markets: MarketSummary[];
}

interface OhlcCandle {
  time: number;
  volumeDusd: string;
  trades: number;
}

interface OhlcResponse {
  mint: string;
  candles: OhlcCandle[];
}

const toRawDusd = (uiAmount: number): number => Math.round(uiAmount * DUSD_SCALE);

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyUserFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  // 1. DUSD Burn Protocol: PumpSwap creator fees routed to the immutable burn program
  // (6gEeY5c75itbSwtBVszzqnvvAi2vNScMf6fN5YETvAWm) and permanently burned as DUSD.
  const burnsRes: DailyBurnsResponse = await fetchURL(`${API_BASE}/api/burns/daily?days=1000`);
  if (!burnsRes || !Array.isArray(burnsRes.points)) {
    throw new Error(`Invalid response from DUSD daily burns API for ${options.dateString}`);
  }
  const burnRow = burnsRes.points.find((p) => p.day === options.dateString);
  if (!burnRow) {
    throw new Error(`Missing DUSD daily burn data for ${options.dateString}`);
  }
  const burnDusdUi = Number(burnRow.total_ui);
  if (!Number.isFinite(burnDusdUi) || burnDusdUi < 0) {
    throw new Error(`Invalid DUSD burn value (${burnRow.total_ui}) for ${options.dateString}`);
  }

  const burnRaw = toRawDusd(burnDusdUi);
  if (burnRaw > 0) {
    dailyFees.add(DUSD_MINT, burnRaw, BURN_PROTOCOL_LABEL);
    dailyUserFees.add(DUSD_MINT, burnRaw, BURN_PROTOCOL_LABEL);
    dailyRevenue.add(DUSD_MINT, burnRaw, BURN_PROTOCOL_LABEL);
    dailyHoldersRevenue.add(DUSD_MINT, burnRaw, BURN_PROTOCOL_LABEL);
  }

  // 2. DUSD Markets: 1.00% trading fees across all DUSD-quoted Meteora DBC and DAMM v2 markets.
  const marketsRes: MarketsResponse = await fetchURL(`${API_BASE}/api/launchpad/markets`);
  if (!marketsRes || !Array.isArray(marketsRes.markets) || marketsRes.markets.length === 0) {
    throw new Error(`Invalid or empty response from DUSD Markets API for ${options.dateString}`);
  }

  const dayStart = options.startOfDay;
  const marketVolumes: number[] = await sdk.util.runInPromisePool({
    items: marketsRes.markets,
    concurrency: 4,
    processor: async (market: MarketSummary): Promise<number> => {
      const ohlc: OhlcResponse = await fetchURL(
        `${API_BASE}/api/launchpad/token/${market.mint}/ohlc?interval=86400&limit=500`
      );
      if (!ohlc || !Array.isArray(ohlc.candles)) {
        throw new Error(`Invalid OHLC response for DUSD Market ${market.mint} on ${options.dateString}`);
      }
      const candle = ohlc.candles.find((c) => Number(c.time) === dayStart);
      if (!candle) return 0;
      const vol = Number(candle.volumeDusd);
      if (!Number.isFinite(vol) || vol < 0) {
        throw new Error(`Invalid volumeDusd (${candle.volumeDusd}) for ${market.mint} on ${options.dateString}`);
      }
      return vol;
    },
  });

  const totalMarketsVolumeDusd = marketVolumes.reduce((sum, v) => sum + v, 0);
  const grossMarketsFeeDusd = totalMarketsVolumeDusd * MARKETS_GROSS_FEE_RATE;

  if (grossMarketsFeeDusd > 0) {
    const grossFeeRaw = toRawDusd(grossMarketsFeeDusd);
    const creatorRaw = toRawDusd(grossMarketsFeeDusd * CREATOR_SHARE_OF_FEE);
    const boostRaw = toRawDusd(grossMarketsFeeDusd * MARKET_BOOST_SHARE_OF_FEE);
    const meteoraRaw = toRawDusd(grossMarketsFeeDusd * METEORA_SHARE_OF_FEE);
    // Assign the exact remainder to protocol fee so supply-side + protocol equals gross fee to the base unit.
    const protocolRaw = grossFeeRaw - creatorRaw - boostRaw - meteoraRaw;

    dailyFees.add(DUSD_MINT, grossFeeRaw, MARKETS_TRADING_FEES_LABEL);
    dailyUserFees.add(DUSD_MINT, grossFeeRaw, MARKETS_TRADING_FEES_LABEL);

    dailySupplySideRevenue.add(DUSD_MINT, creatorRaw, CREATOR_FEES_LABEL);
    dailySupplySideRevenue.add(DUSD_MINT, boostRaw, MARKET_BOOST_LABEL);
    dailySupplySideRevenue.add(DUSD_MINT, meteoraRaw, METEORA_FEES_LABEL);

    dailyRevenue.add(DUSD_MINT, protocolRaw, PROTOCOL_FEES_LABEL);
    dailyProtocolRevenue.add(DUSD_MINT, protocolRaw, PROTOCOL_FEES_LABEL);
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
  Fees: "Combines 1.00% trading fees on DUSD Markets (DUSD-quoted Solana launchpad pools on Meteora DBC and DAMM v2) and PumpSwap creator fees routed into the immutable DUSD Burn Protocol (6gEeY5c75itbSwtBVszzqnvvAi2vNScMf6fN5YETvAWm) to buy and burn DUSD.",
  UserFees: "All trading fees paid by users on DUSD Markets plus DUSD PumpSwap creator fees captured by the immutable Burn Protocol.",
  Revenue: "DUSD Markets 0.10% protocol fee (10% of the 1% trading fee) plus 100% of PumpSwap creator fees executed by the DUSD Burn Protocol.",
  ProtocolRevenue: "0.10% of DUSD Markets trading volume (10% of the 1% trading fee) retained by the DUSD Markets protocol.",
  HoldersRevenue: "100% of DUSD PumpSwap creator fees routed to the immutable Burn Protocol treasury PDA and used to permanently buy back and burn DUSD.",
  SupplySideRevenue: "0.60% creator routing allocation, 0.10% weekly Market Boost buyback pot for launched markets, and 0.20% Meteora protocol fee on DUSD Markets volume.",
};

const breakdownMethodology = {
  Fees: {
    [MARKETS_TRADING_FEES_LABEL]: "1.00% gross trading fee across all DUSD Markets bonding-curve and graduated DAMM v2 pools.",
    [BURN_PROTOCOL_LABEL]: "DUSD permanently bought back and burned via the immutable Burn Protocol funded by DUSD PumpSwap creator fees.",
  },
  UserFees: {
    [MARKETS_TRADING_FEES_LABEL]: "1.00% gross trading fee paid by traders on DUSD Markets.",
    [BURN_PROTOCOL_LABEL]: "PumpSwap creator-fee DUSD buybacks and burns funded by DUSD trading activity.",
  },
  Revenue: {
    [PROTOCOL_FEES_LABEL]: "0.10% of DUSD Markets trading volume retained by the DUSD Markets protocol.",
    [BURN_PROTOCOL_LABEL]: "100% of DUSD Burn Protocol creator-fee buybacks permanently burned on Solana.",
  },
  ProtocolRevenue: {
    [PROTOCOL_FEES_LABEL]: "0.10% of DUSD Markets trading volume (10% of the 1% trading fee) retained by the DUSD Markets protocol.",
  },
  HoldersRevenue: {
    [BURN_PROTOCOL_LABEL]: "DUSD permanently burned on-chain by the immutable Burn Protocol (6gEeY5c75itbSwtBVszzqnvvAi2vNScMf6fN5YETvAWm), directly reducing circulating supply for DUSD holders.",
  },
  SupplySideRevenue: {
    [CREATOR_FEES_LABEL]: "0.60% of DUSD Markets trading volume allocated to token creators (creator revenue or launched-token buyback & burn).",
    [MARKET_BOOST_LABEL]: "0.10% of DUSD Markets trading volume pooled into the weekly Market Boost buyback for launched tokens.",
    [METEORA_FEES_LABEL]: "0.20% of DUSD Markets trading volume retained by Meteora.",
  },
};

const adapter: SimpleAdapter = {
  version: 1,
  chains: [CHAIN.SOLANA],
  start: "2026-11-07",
  fetch,
  methodology,
  breakdownMethodology,
};

export default adapter;
