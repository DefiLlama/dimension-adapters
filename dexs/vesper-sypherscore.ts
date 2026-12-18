import ADDRESSES from "../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { fetchBuilderCodeDataV2 } from "../helpers/hyperliquid-v2";
import { fetchLighterPartnerStats, LIGHTER_PARTNER_FEES_LABEL } from "../helpers/lighter";
import { httpGet } from "../utils/fetchURL";

// verifiable in the builder field of Vesper orders and the public builder_fills archive
const HL_BUILDER_ADDRESS = "0x0ee49cd701e9575d683e409e23750a487e521053";
const LIGHTER_RH_PARTNER_ACCOUNT = "5887";

// same FeeManager as fees/risex-perps.ts, Vesper is builderId 5
const RISEX_FEE_MANAGER = "0x11541dc387b9c307043ea732127df92b80bab52b";
const RISEX_BUILDER_EVENT_ABI = "event CollectedBuilderFees(uint16 indexed builderId, address indexed token, uint256 amount)";
const RISEX_BUILDER_EVENT_TOPIC = "0x9d815aafa55dba13763c918f5c3ee0623d0494fe91f130462eff307742155115";
const RISEX_BUILDER_ID_TOPIC = "0x0000000000000000000000000000000000000000000000000000000000000005";
const RISE_RPC_MAX_BLOCK_RANGE = 5000;
// fee events use 18 decimals, USDC 6
const WAD_TO_USDC = 10n ** 12n;
// Vesper charges 0.5 bps on RISEx (50 ppm in the order events), so volume = fees * 20,000
const RISEX_VOLUME_PER_FEE = 20_000n;

const ONDO_START = "2026-11-14";

const LABELS = {
  HYPERLIQUID: "Hyperliquid Builder Code Fees",
  ONDO: "Ondo Perps Builder Code Fees",
  LIGHTER_RH: LIGHTER_PARTNER_FEES_LABEL,
  RISEX: "RISEx Builder Code Fees",
  POPDEX: "PopDEX Builder Code Fees",
  TXFLOW: "TxFlow Builder Code Fees",
  IMPERIAL: "Imperial Builder Code Fees",
};

interface VesperDailyFeed {
  volumeUsd?: string | number;
  builderFeesUsd?: string | number;
}

function parseFiniteNonNegative(raw: unknown, field: string, venue: string, day: string): number {
  let value: number;
  if (typeof raw === "number") {
    value = raw;
  } else if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed === "") {
      throw new Error(`Missing ${venue} ${field} for ${day}`);
    }
    value = Number(trimmed);
  } else {
    throw new Error(`Invalid ${venue} ${field} (${String(raw)}) for ${day}`);
  }
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`Invalid ${venue} ${field} (${String(raw)}) for ${day}`);
  }
  return value;
}

async function fetchHyperliquid(options: FetchOptions) {
  const { dailyVolume, dailyFees: builderFees } = await fetchBuilderCodeDataV2({ options, builderAddresses: [HL_BUILDER_ADDRESS], market: "perps" });
  const dailyFees = options.createBalances();
  dailyFees.add(builderFees, LABELS.HYPERLIQUID);
  return { dailyVolume, dailyFees, dailyRevenue: dailyFees.clone(), dailyProtocolRevenue: dailyFees.clone() };
}

async function fetchLighterRh(options: FetchOptions) {
  const { dailyVolume, dailyFees } = await fetchLighterPartnerStats(options, LIGHTER_RH_PARTNER_ACCOUNT);
  return { dailyVolume, dailyFees, dailyRevenue: dailyFees.clone(), dailyProtocolRevenue: dailyFees.clone() };
}

async function fetchRisex(options: FetchOptions) {
  const logs = await options.getLogs({
    target: RISEX_FEE_MANAGER,
    eventAbi: RISEX_BUILDER_EVENT_ABI,
    topics: [RISEX_BUILDER_EVENT_TOPIC, RISEX_BUILDER_ID_TOPIC],
    maxBlockRange: RISE_RPC_MAX_BLOCK_RANGE,
  });
  const builderFees = logs.reduce((sum: bigint, log: any) => sum + BigInt(log.amount), 0n);
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  dailyVolume.add(ADDRESSES.rise.USDC, builderFees * RISEX_VOLUME_PER_FEE / WAD_TO_USDC);
  dailyFees.add(ADDRESSES.rise.USDC, builderFees / WAD_TO_USDC, LABELS.RISEX);
  return { dailyVolume, dailyFees, dailyRevenue: dailyFees.clone(), dailyProtocolRevenue: dailyFees.clone() };
}

// daily totals published by Vesper from each venue's records of its builder code
function fetchVesperFeed(venue: string, label: string) {
  return async (options: FetchOptions) => {
    const data: VesperDailyFeed = await httpGet(`https://sypherscore.com/static/defillama/${venue}/${options.dateString}.json`);
    const volumeUsd = parseFiniteNonNegative(data.volumeUsd, "volumeUsd", venue, options.dateString);
    const builderFeesUsd = parseFiniteNonNegative(data.builderFeesUsd, "builderFeesUsd", venue, options.dateString);
    const dailyFees = options.createBalances();
    dailyFees.addUSDValue(builderFeesUsd, label);
    return { dailyVolume: volumeUsd, dailyFees, dailyRevenue: dailyFees.clone(), dailyProtocolRevenue: dailyFees.clone() };
  };
}

// venues where Vesper executes user trades with $0 extra builder fee (volume-only attribution)
function fetchVolumeOnlyFeed(venue: string) {
  return async (options: FetchOptions) => {
    const data: VesperDailyFeed = await httpGet(`https://sypherscore.com/static/defillama/${venue}/${options.dateString}.json`);
    const volumeUsd = parseFiniteNonNegative(data.volumeUsd, "volumeUsd", venue, options.dateString);
    const dailyFees = options.createBalances();
    return { dailyVolume: volumeUsd, dailyFees, dailyRevenue: dailyFees.clone(), dailyProtocolRevenue: dailyFees.clone() };
  };
}

// OFF_CHAIN combines QFEX (whitelisted builder domain=sypherscore.com, $0 extra builder fee, from 2026-10-01)
// and Ondo Perps (/v1/builder_code/stats report, from 2026-11-14)
async function fetchOffChain(options: FetchOptions) {
  const qfexData: VesperDailyFeed = await httpGet(`https://sypherscore.com/static/defillama/qfex/${options.dateString}.json`);
  let dailyVolume = parseFiniteNonNegative(qfexData.volumeUsd, "volumeUsd", "qfex", options.dateString);
  const dailyFees = options.createBalances();

  if (options.dateString >= ONDO_START) {
    const ondoData: VesperDailyFeed = await httpGet(`https://sypherscore.com/static/defillama/ondo/${options.dateString}.json`);
    dailyVolume += parseFiniteNonNegative(ondoData.volumeUsd, "volumeUsd", "ondo", options.dateString);
    const ondoFees = parseFiniteNonNegative(ondoData.builderFeesUsd, "builderFeesUsd", "ondo", options.dateString);
    dailyFees.addUSDValue(ondoFees, LABELS.ONDO);
  }

  return { dailyVolume, dailyFees, dailyRevenue: dailyFees.clone(), dailyProtocolRevenue: dailyFees.clone() };
}

const adapter: SimpleAdapter = {
  version: 1,
  adapter: {
    [CHAIN.HYPERLIQUID]: { fetch: fetchHyperliquid, start: "2026-08-27" },
    // QFEX (official domain=sypherscore.com whitelist, from 2026-10-01) + Ondo Perps (/v1/builder_code/stats, from 2026-11-14)
    [CHAIN.OFF_CHAIN]: { fetch: fetchOffChain, start: "2026-10-01" },
    [CHAIN.ROBINHOOD]: { fetch: fetchLighterRh, start: "2026-08-21" },
    [CHAIN.RISE]: { fetch: fetchRisex, start: "2026-08-01" },
    // PopDEX fills with builderWalletId = HL_BUILDER_ADDRESS, Builder precompile 0x0000000000000000000000000000000000001012
    [CHAIN.MORPH_TACHYON]: { fetch: fetchVesperFeed("popdex", LABELS.POPDEX), start: "2026-11-03" },
    // TxFlow fills with builder = HL_BUILDER_ADDRESS
    [CHAIN.TXFLOW]: { fetch: fetchVesperFeed("txflow", LABELS.TXFLOW), start: "2026-11-09" },
    // Imperial fills with builderCode "VESPER", program ARmavNtb6xs7SpH3geahw434fwTrVw5BSvJf36CAbWKB
    [CHAIN.SOLANA]: { fetch: fetchVesperFeed("imperial", LABELS.IMPERIAL), start: "2026-11-23" },
    // BULK fills executed by Vesper sessions ($0 extra builder fee)
    [CHAIN.BULK]: { fetch: fetchVolumeOnlyFeed("bulk"), start: "2026-09-05" },
  },
  doublecounted: true,
  methodology: {
    Volume: "Notional value of perpetual trades placed by the Vesper market-making bot for its users across Hyperliquid (HIP-3 markets), QFEX, Ondo Perps, Lighter (Robinhood Chain), RISEx, PopDEX, TxFlow, Imperial, and BULK, counting only fills attributed to Vesper sessions or builder/partner codes on each venue.",
    Fees: "Builder and partner fees paid by users to Vesper on top of each venue's own trading fees across Hyperliquid, Ondo Perps, Lighter (Robinhood Chain), RISEx, PopDEX, TxFlow, and Imperial; excludes exchange trading fees, HIP-3 deployer fees, and $0-builder-fee venues (QFEX and BULK).",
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
