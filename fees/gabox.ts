import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { httpGet } from "../utils/fetchURL";

// Gabox's API is built from these on-chain sources:
//   Gabox program: GaBoxR9nYcK1zeu8EvSJVHV3SrYpCFmvbh2MLgobMcUA
//   Fee claimer on every Gabox Meteora DBC config: 5WcPTEQ59UqpQzjZUPbU8QRGCbj7NeQNLDa7DbsLkLKT
//   Meteora DBC: dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN, DAMM v2: cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG
const API = "https://actions.gabox.fun/v1/stats/daily";

interface PackQuote {
  quoteMint: string;
  fees: string;
  protocolFees: string;
  holderFees: string;
  referrerFees: string;
  creatorFees: string;
}

interface TradingQuote {
  quoteMint: string;
  curve: { fees: string; meteoraFees: string; referralFees: string; creatorFees: string; gaboxFees: string };
  graduated: { gaboxFees: string };
}

interface DailyStats {
  date: string;
  complete: boolean;
  packsWithoutEvent: number;
  quotes: PackQuote[];
  trading: { complete: boolean; quotes: TradingQuote[] };
}

const LABELS = {
  PACK_FEES: "Pack Fees",
  CURVE_FEES: "Bonding Curve Trading Fees",
  LP_FEES: "DAMM v2 LP Fees",
  PACK_TO_GABOX: "Pack Fees To Gabox",
  PACK_TO_HOLDERS: "Pack Fees To Coin Holders",
  PACK_TO_REFERRERS: "Pack Fees To Referrers",
  PACK_TO_CREATORS: "Pack Fees To Creators",
  CURVE_TO_GABOX: "Bonding Curve Fees To Gabox",
  CURVE_TO_CREATORS: "Bonding Curve Fees To Creators",
  CURVE_TO_METEORA: "Bonding Curve Fees To Meteora",
  CURVE_TO_REFERRALS: "Bonding Curve Fees To Referrals",
  LP_TO_GABOX: "DAMM v2 LP Fees To Gabox",
};

const fetch = async (options: FetchOptions) => {
  const { data }: { data: DailyStats } = await httpGet(`${API}?date=${options.dateString}`);
  if (!data || data.date !== options.dateString) throw new Error(`gabox: no stats for ${options.dateString}`);
  if (!data.complete || !data.trading?.complete) throw new Error(`gabox: stats for ${options.dateString} are not complete yet`);
  if (data.packsWithoutEvent > 0) throw new Error(`gabox: ${data.packsWithoutEvent} packs on ${options.dateString} have no purchase event`);

  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  for (const q of data.quotes) {
    dailyFees.add(q.quoteMint, q.fees, LABELS.PACK_FEES);
    dailyRevenue.add(q.quoteMint, q.protocolFees, LABELS.PACK_TO_GABOX);
    dailySupplySideRevenue.add(q.quoteMint, q.holderFees, LABELS.PACK_TO_HOLDERS);
    dailySupplySideRevenue.add(q.quoteMint, q.referrerFees, LABELS.PACK_TO_REFERRERS);
    dailySupplySideRevenue.add(q.quoteMint, q.creatorFees, LABELS.PACK_TO_CREATORS);
  }

  for (const { quoteMint, curve, graduated } of data.trading.quotes) {
    dailyFees.add(quoteMint, curve.fees, LABELS.CURVE_FEES);
    dailyFees.add(quoteMint, graduated.gaboxFees, LABELS.LP_FEES);
    dailyRevenue.add(quoteMint, curve.gaboxFees, LABELS.CURVE_TO_GABOX);
    dailyRevenue.add(quoteMint, graduated.gaboxFees, LABELS.LP_TO_GABOX);
    dailySupplySideRevenue.add(quoteMint, curve.creatorFees, LABELS.CURVE_TO_CREATORS);
    dailySupplySideRevenue.add(quoteMint, curve.meteoraFees, LABELS.CURVE_TO_METEORA);
    dailySupplySideRevenue.add(quoteMint, curve.referralFees, LABELS.CURVE_TO_REFERRALS);
  }

  return {
    dailyFees,
    dailyUserFees: dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  };
};

const methodology = {
  Fees: "Pack fees paid on Gabox machines, trading fees on Gabox coins' Meteora bonding curves, and the LP fees Gabox's locked liquidity earns in their graduated Meteora DAMM v2 pools.",
  UserFees: "Pack fees and bonding curve trading fees paid by users, plus the DAMM v2 trading fees earned by Gabox's locked liquidity.",
  Revenue: "Gabox's part of pack fees, its share of bonding curve fees after the creator's share, and the LP fees of its locked liquidity in DAMM v2 pools.",
  ProtocolRevenue: "Gabox's part of pack fees, its share of bonding curve fees after the creator's share, and the LP fees of its locked liquidity in DAMM v2 pools, all kept by Gabox.",
  SupplySideRevenue: "Pack fees paid to coin holders, referrers and creators, and bonding curve fees paid to creators, Meteora and referrals.",
};

const revenueBreakdown = {
  [LABELS.PACK_TO_GABOX]: "Part of the pack fee sent to the Gabox platform admin.",
  [LABELS.CURVE_TO_GABOX]: "Gabox's partner share of bonding curve trading fees, after the creator's share.",
  [LABELS.LP_TO_GABOX]: "LP fees earned by Gabox's permanently locked liquidity in graduated DAMM v2 pools.",
};

const breakdownMethodology = {
  Fees: {
    [LABELS.PACK_FEES]: "Pack fee charged by the Gabox program on each pack purchase, read from the purchase event.",
    [LABELS.CURVE_FEES]: "Trading fees on the Meteora DBC bonding curves of Gabox coins.",
    [LABELS.LP_FEES]: "LP fees earned by Gabox's permanently locked liquidity in the Meteora DAMM v2 pools that Gabox coins graduated to.",
  },
  Revenue: revenueBreakdown,
  ProtocolRevenue: revenueBreakdown,
  SupplySideRevenue: {
    [LABELS.PACK_TO_HOLDERS]: "Part of the pack fee paid to holders of the machine's coin.",
    [LABELS.PACK_TO_REFERRERS]: "Part of the pack fee paid to the buyer's referrer.",
    [LABELS.PACK_TO_CREATORS]: "Part of the pack fee paid to the machine's creator or fan coin launcher.",
    [LABELS.CURVE_TO_CREATORS]: "Creator's share of bonding curve trading fees, by each machine's fee plan.",
    [LABELS.CURVE_TO_METEORA]: "Meteora DBC protocol fee.",
    [LABELS.CURVE_TO_REFERRALS]: "Referral part of the Meteora DBC protocol fee.",
  },
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.SOLANA],
  start: "2026-12-19", // the API tracks trading fees from 2026-12-18 09:12 UTC
  doublecounted: true, // Gabox coins trade on Meteora DBC curves and DAMM v2 pools, also counted on Meteora's listings
  methodology,
  breakdownMethodology,
};

export default adapter;
