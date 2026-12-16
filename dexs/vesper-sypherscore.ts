import ADDRESSES from "../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { fetchBuilderCodeDataV2 } from "../helpers/hyperliquid-v2";
import { getLogsSplitAtCap } from "../helpers/logs";
import fetchURL, { httpGet } from "../utils/fetchURL";

// Hyperliquid HIP-3 builder address (verifiable in the builder field of Vesper orders and the public builder_fills archive)
const HL_BUILDER_ADDRESS = "0x0ee49cd701e9575d683e409e23750a487e521053";

// Lighter on Robinhood Chain partner account index (verifiable via api.rh.lighter.xyz/api/v1/partnerStats?account_index=5887)
const LIGHTER_RH_PARTNER_STATS_URL = "https://api.rh.lighter.xyz/api/v1/partnerStats";
const LIGHTER_RH_PARTNER_ACCOUNT = "5887";

// RISEx FeeManager contract on RISE Chain (see fees/risex-perps.ts); builderId = 5 is Vesper's registered builder
const RISE_USDC = ADDRESSES.rise.USDC;
const RISEX_FEE_MANAGER = "0x11541dc387b9c307043ea732127df92b80bab52b";
const RISEX_BUILDER_EVENT_ABI = "event CollectedBuilderFees(uint16 indexed builderId, address indexed token, uint256 amount)";
const RISEX_BUILDER_EVENT_TOPIC = "0x9d815aafa55dba13763c918f5c3ee0623d0494fe91f130462eff307742155115";
const RISEX_BUILDER_ID_TOPIC = "0x0000000000000000000000000000000000000000000000000000000000000005";
// FeeManager logs use 18 decimals (WAD), RISE USDC uses 6 decimals
const WAD_TO_USDC = 10n ** 12n;
// Vesper sets a fixed 0.5 bps (50 ppm, i.e. 1 / 20,000) builder fee rate for builder_id = 5 on RISEx
const RISEX_NOTIONAL_MULTIPLIER = 20_000n;

// On-chain / venue references for API-backed closed UTC daily feeds:
// PopDEX Morph Tachyon Builder precompile (see helpers/popdex.ts): 0x0000000000000000000000000000000000001012
// Imperial Solana perp program (see dexs/imperial/index.ts): ARmavNtb6xs7SpH3geahw434fwTrVw5BSvJf36CAbWKB
const FEED_BASE = "https://sypherscore.com/static/defillama";
const NON_NEGATIVE_NUM = /^\d+(\.\d+)?$/;

const LABELS = {
  HYPERLIQUID: "Hyperliquid Builder Code Fees",
  ONDO: "Ondo Perps Builder Code Fees",
  LIGHTER_RH: "Lighter Robinhood Partner Fees",
  RISEX: "RISEx Builder Code Fees",
  POPDEX: "PopDEX Builder Code Fees",
  TXFLOW: "TxFlow Builder Code Fees",
  IMPERIAL: "Imperial Builder Code Fees",
};

function parseNonNegative(raw: unknown, field: string, venue: string, dateString: string): number {
  const s = typeof raw === "number" ? String(raw) : typeof raw === "string" ? raw.trim() : "";
  if (!s || !NON_NEGATIVE_NUM.test(s)) {
    throw new Error(`Invalid ${venue} ${field} for ${dateString}: ${JSON.stringify(raw)}`);
  }
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0) {
    throw new Error(`Non-finite ${venue} ${field} for ${dateString}: ${JSON.stringify(raw)}`);
  }
  return n;
}

function makeDailyFeedFetcher(slug: string, venue: string, label: string) {
  return async (options: FetchOptions) => {
    const res = await httpGet(`${FEED_BASE}/${slug}/${options.dateString}.json`);
    const volumeUsd = parseNonNegative(res?.volumeUsd, "volumeUsd", venue, options.dateString);
    const builderFeesUsd = parseNonNegative(res?.builderFeesUsd, "builderFeesUsd", venue, options.dateString);
    const dailyFees = options.createBalances();
    dailyFees.addUSDValue(builderFeesUsd, label);
    return {
      dailyVolume: volumeUsd,
      dailyFees,
      dailyRevenue: dailyFees.clone(),
      dailyProtocolRevenue: dailyFees.clone(),
    };
  };
}

async function fetchHyperliquid(options: FetchOptions) {
  const { dailyVolume, dailyFees: builderFees } = await fetchBuilderCodeDataV2({
    options,
    builderAddresses: [HL_BUILDER_ADDRESS],
    market: "perps",
  });
  const dailyFees = options.createBalances();
  dailyFees.add(builderFees, LABELS.HYPERLIQUID);
  return { dailyVolume, dailyFees, dailyRevenue: dailyFees.clone(), dailyProtocolRevenue: dailyFees.clone() };
}

// Lighter partnerStats returns total_taker_volume separately from total_maker_volume; use taker volume only
// to avoid double-counting fills where Vesper participates on both sides, while keeping actual partner fees.
async function fetchLighterRh(options: FetchOptions) {
  const url = `${LIGHTER_RH_PARTNER_STATS_URL}?account_index=${LIGHTER_RH_PARTNER_ACCOUNT}&start_timestamp=${options.startTimestamp * 1000}&end_timestamp=${options.endTimestamp * 1000 - 1}`;
  const res = await fetchURL(url);
  if (res?.code !== 200 || res.total_taker_volume == null || res.total_fees_earned == null) {
    throw new Error(`Lighter partnerStats failed for account ${LIGHTER_RH_PARTNER_ACCOUNT} on ${options.chain}: ${JSON.stringify(res)}`);
  }
  const takerVolume = parseNonNegative(res.total_taker_volume, "total_taker_volume", "Lighter RH", options.dateString);
  const partnerFees = parseNonNegative(res.total_fees_earned, "total_fees_earned", "Lighter RH", options.dateString);
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  dailyVolume.addUSDValue(takerVolume);
  dailyFees.addUSDValue(partnerFees, LABELS.LIGHTER_RH);
  return { dailyVolume, dailyFees, dailyRevenue: dailyFees.clone(), dailyProtocolRevenue: dailyFees.clone() };
}

async function fetchRisex(options: FetchOptions) {
  const getLogs = getLogsSplitAtCap(options, 1000);
  const logs = await getLogs({
    target: RISEX_FEE_MANAGER,
    eventAbi: RISEX_BUILDER_EVENT_ABI,
    topics: [RISEX_BUILDER_EVENT_TOPIC, RISEX_BUILDER_ID_TOPIC],
  });
  let totalRaw = 0n;
  for (const log of logs) {
    totalRaw += BigInt((log as any).amount);
  }
  const feesUsdc = totalRaw / WAD_TO_USDC;
  const volumeUsdc = (totalRaw * RISEX_NOTIONAL_MULTIPLIER) / WAD_TO_USDC;
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  dailyVolume.add(RISE_USDC, volumeUsdc);
  dailyFees.add(RISE_USDC, feesUsdc, LABELS.RISEX);
  return {
    dailyVolume,
    dailyFees,
    dailyRevenue: dailyFees.clone(),
    dailyProtocolRevenue: dailyFees.clone(),
  };
}

const adapter: SimpleAdapter = {
  version: 1,
  adapter: {
    [CHAIN.HYPERLIQUID]: { fetch: fetchHyperliquid, start: "2026-08-27" },
    [CHAIN.OFF_CHAIN]: {
      // Vesper's daily copy of Ondo's /v1/builder_code/stats report for its builder code
      fetch: makeDailyFeedFetcher("ondo", "Ondo", LABELS.ONDO),
      start: "2026-11-14",
    },
    [CHAIN.ROBINHOOD]: { fetch: fetchLighterRh, start: "2026-08-21" },
    [CHAIN.RISE]: { fetch: fetchRisex, start: "2026-08-01" },
    [CHAIN.MORPH_TACHYON]: {
      // Closed UTC daily totals from PopDEX /fills tagged with Vesper's builderWalletId 0x0ee49cd7...
      // On-chain Builder precompile: 0x0000000000000000000000000000000000001012 (see helpers/popdex.ts)
      fetch: makeDailyFeedFetcher("popdex", "PopDEX", LABELS.POPDEX),
      start: "2026-11-03",
    },
    [CHAIN.TXFLOW]: {
      // Closed UTC daily totals from TxFlow fill records tagged with Vesper's builder address 0x0ee49cd7...
      fetch: makeDailyFeedFetcher("txflow", "TxFlow", LABELS.TXFLOW),
      start: "2026-11-09",
    },
    [CHAIN.SOLANA]: {
      // Closed UTC daily totals from Imperial perp fills tagged with Vesper's builderCode "VESPER" (0.3 bps)
      // On-chain Imperial Solana perp program: ARmavNtb6xs7SpH3geahw434fwTrVw5BSvJf36CAbWKB (see dexs/imperial/index.ts)
      fetch: makeDailyFeedFetcher("imperial", "Imperial", LABELS.IMPERIAL),
      start: "2026-11-23",
    },
  },
  doublecounted: true,
  methodology: {
    Volume: "Notional value of perpetual trades placed by the Vesper market-making bot for its users across Hyperliquid (HIP-3 markets), Ondo Perps, Lighter (Robinhood Chain, taker volume only), RISEx, PopDEX, TxFlow, and Imperial, counting only fills attributed to Vesper's builder or partner code on each venue.",
    Fees: "Builder and partner fees paid by users to Vesper on top of each venue's own trading fees across Hyperliquid, Ondo Perps, Lighter (Robinhood Chain), RISEx, PopDEX, TxFlow, and Imperial; excludes exchange trading fees and HIP-3 deployer fees.",
    Revenue: "All builder and partner fees from Vesper trades across supported venues, kept by Vesper.",
    ProtocolRevenue: "All builder and partner fees from Vesper trades across supported venues, received by Vesper.",
  },
  breakdownMethodology: {
    Fees: {
      [LABELS.HYPERLIQUID]: "Builder code fees paid by users on Hyperliquid perpetual trades placed through Vesper.",
      [LABELS.ONDO]: "Builder code fees paid by users on Ondo Perps trades placed through Vesper, from Ondo's daily builder code report.",
      [LABELS.LIGHTER_RH]: "Partner fees paid by users on Lighter (Robinhood Chain) trades routed through Vesper partner account 5887.",
      [LABELS.RISEX]: "On-chain builder code fees (0.5 bps, builderId 5) accrued to Vesper on RISEx FeeManager.",
      [LABELS.POPDEX]: "Builder code fees (0.3 bps) paid by users on PopDEX fills attributed to Vesper's builder wallet.",
      [LABELS.TXFLOW]: "Builder code fees (0.3 bps) paid by users on TxFlow fills attributed to Vesper's builder wallet.",
      [LABELS.IMPERIAL]: "Builder code fees (0.3 bps) paid by users on Imperial Solana perp fills carrying Vesper's VESPER builder code.",
    },
    Revenue: {
      [LABELS.HYPERLIQUID]: "Builder code fees from Hyperliquid perpetual trades, kept by Vesper.",
      [LABELS.ONDO]: "Builder code fees from Ondo Perps trades, kept by Vesper.",
      [LABELS.LIGHTER_RH]: "Partner fees from Lighter (Robinhood Chain) trades, kept by Vesper.",
      [LABELS.RISEX]: "Builder code fees from RISEx perpetual trades, kept by Vesper.",
      [LABELS.POPDEX]: "Builder code fees from PopDEX perpetual trades, kept by Vesper.",
      [LABELS.TXFLOW]: "Builder code fees from TxFlow perpetual trades, kept by Vesper.",
      [LABELS.IMPERIAL]: "Builder code fees from Imperial Solana perpetual trades, kept by Vesper.",
    },
    ProtocolRevenue: {
      [LABELS.HYPERLIQUID]: "Builder code fees from Hyperliquid perpetual trades, received by Vesper.",
      [LABELS.ONDO]: "Builder code fees from Ondo Perps trades, received by Vesper.",
      [LABELS.LIGHTER_RH]: "Partner fees from Lighter (Robinhood Chain) trades, received by Vesper.",
      [LABELS.RISEX]: "Builder code fees from RISEx perpetual trades, received by Vesper.",
      [LABELS.POPDEX]: "Builder code fees from PopDEX perpetual trades, received by Vesper.",
      [LABELS.TXFLOW]: "Builder code fees from TxFlow perpetual trades, received by Vesper.",
      [LABELS.IMPERIAL]: "Builder code fees from Imperial Solana perpetual trades, received by Vesper.",
    },
  },
};

export default adapter;
