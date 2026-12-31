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
const LIGHTER_RH_PARTNER_START = "2026-08-21";
const LIGHTER_RH_DIRECT_START = "2026-10-04";

const LABELS = {
  HYPERLIQUID: "Hyperliquid Builder Code Fees",
  ONDO: "Ondo Perps Builder Code Fees",
  LIGHTER_RH: LIGHTER_PARTNER_FEES_LABEL,
  RISEX: "RISEx Builder Code Fees",
  POPDEX: "PopDEX Builder Code Fees",
  TXFLOW: "TxFlow Builder Code Fees",
  IMPERIAL: "Imperial Builder Code Fees",
};

async function fetchHyperliquid(options: FetchOptions) {
  const { dailyVolume, dailyFees: builderFees } = await fetchBuilderCodeDataV2({ options, builderAddresses: [HL_BUILDER_ADDRESS], market: "perps" });
  const dailyFees = options.createBalances();
  dailyFees.add(builderFees, LABELS.HYPERLIQUID);
  return { dailyVolume, dailyFees, dailyRevenue: dailyFees.clone(), dailyProtocolRevenue: dailyFees.clone() };
}

async function fetchRobinhood(options: FetchOptions) {
  const arcus = await getVesperDay("arcus", options);
  const directLighter = options.dateString >= LIGHTER_RH_DIRECT_START
    ? await getVesperDay("lighter-rh", options)
    : { volume: 0, fees: 0 };
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  dailyVolume.addUSDValue(arcus.volume + directLighter.volume);
  if (options.dateString >= LIGHTER_RH_PARTNER_START) {
    const partner = await fetchLighterPartnerStats(options, LIGHTER_RH_PARTNER_ACCOUNT);
    dailyVolume.add(partner.dailyVolume);
    dailyFees.add(partner.dailyFees);
  }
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

// daily totals published by Vesper from each venue's builder-code or session-attributed records
async function getVesperDay(venue: string, options: FetchOptions) {
  const { volumeUsd, builderFeesUsd } = await httpGet(`https://sypherscore.com/static/defillama/${venue}/${options.dateString}.json`);
  const volume = Number(volumeUsd);
  const fees = Number(builderFeesUsd);
  if (volumeUsd == null || builderFeesUsd == null || !Number.isFinite(volume) || !Number.isFinite(fees) || volume < 0 || fees < 0) {
    throw new Error(`Invalid ${venue} totals for ${options.dateString}`);
  }
  return { volume, fees };
}

function fetchVesperFeed(venue: string, label: string) {
  return async (options: FetchOptions) => {
    const { volume, fees } = await getVesperDay(venue, options);
    const dailyFees = options.createBalances();
    dailyFees.addUSDValue(fees, label);
    return { dailyVolume: volume, dailyFees, dailyRevenue: dailyFees.clone(), dailyProtocolRevenue: dailyFees.clone() };
  };
}

async function fetchOffChain(options: FetchOptions) {
  const qfex = await getVesperDay("qfex", options);
  const ondo = options.dateString >= ONDO_START ? await getVesperDay("ondo", options) : { volume: 0, fees: 0 };
  const dailyFees = options.createBalances();
  dailyFees.addUSDValue(ondo.fees, LABELS.ONDO);
  return { dailyVolume: qfex.volume + ondo.volume, dailyFees, dailyRevenue: dailyFees.clone(), dailyProtocolRevenue: dailyFees.clone() };
}

async function fetchBulk(options: FetchOptions) {
  const { volume } = await getVesperDay("bulk", options);
  return { dailyVolume: volume };
}

const adapter: SimpleAdapter = {
  version: 1,
  adapter: {
    [CHAIN.HYPERLIQUID]: { fetch: fetchHyperliquid, start: "2026-08-27" },
    // QFEX orders with builder domain sypherscore.com, plus Ondo Perps' /v1/builder_code/stats report from 2026-11-14
    [CHAIN.OFF_CHAIN]: { fetch: fetchOffChain, start: "2026-10-01" },
    // Arcus fills attributed to Vesper sessions (from 2026-07-27), Lighter RH partner account 5887 (from 2026-08-21),
    // and non-partner Lighter RH delta-neutral / spread legs (from 2026-10-04)
    [CHAIN.ROBINHOOD]: { fetch: fetchRobinhood, start: "2026-07-27" },
    [CHAIN.RISE]: { fetch: fetchRisex, start: "2026-08-01" },
    // PopDEX fills with builderWalletId = HL_BUILDER_ADDRESS, Builder precompile 0x0000000000000000000000000000000000001012
    [CHAIN.MORPH_TACHYON]: { fetch: fetchVesperFeed("popdex", LABELS.POPDEX), start: "2026-11-03" },
    // TxFlow fills with builder = HL_BUILDER_ADDRESS
    [CHAIN.TXFLOW]: { fetch: fetchVesperFeed("txflow", LABELS.TXFLOW), start: "2026-11-09" },
    // Imperial fills with builderCode "VESPER", program ARmavNtb6xs7SpH3geahw434fwTrVw5BSvJf36CAbWKB
    [CHAIN.SOLANA]: { fetch: fetchVesperFeed("imperial", LABELS.IMPERIAL), start: "2026-11-23" },
    // BULK fills placed by Vesper sessions
    [CHAIN.BULK]: { fetch: fetchBulk, start: "2026-09-05" },
  },
  doublecounted: true,
  methodology: {
    Volume: "Notional value of perpetual trades placed by the Vesper market-making bot for its users across Hyperliquid (HIP-3 markets), QFEX, Ondo Perps, Arcus, Lighter (Robinhood Chain), RISEx, PopDEX, TxFlow, Imperial, and BULK, counting only fills attributed to Vesper sessions or builder/partner codes on each venue.",
    Fees: "Builder and partner fees paid by users to Vesper on top of each venue's own trading fees across Hyperliquid, Ondo Perps, Lighter (Robinhood Chain) partner account 5887, RISEx, PopDEX, TxFlow, and Imperial; excludes exchange trading fees and HIP-3 deployer fees. Vesper charges no builder fee on QFEX, BULK, Arcus, or non-partner Lighter (Robinhood Chain) legs.",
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
