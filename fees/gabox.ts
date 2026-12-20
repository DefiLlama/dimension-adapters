import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { httpGet } from "../utils/fetchURL";

// Gabox (https://gabox.fun) is a gacha launchpad on Solana. Users buy packs on
// a coin's machine; each coin trades on a Meteora DBC curve and graduates to a
// Meteora DAMM v2 pool.
//
// Data: Gabox's public API, GET /v1/stats/daily?date=YYYY-MM-DD (one UTC day).
// - Pack fees: summed from the program's own purchase events (PackBought,
//   PackBoughtV2, TokenPurchase); each split is what the program charged.
// - Trading fees: growth of each pool's running fee totals (DBC
//   total_trading_quote_fee / total_protocol_quote_fee, DAMM v2 total_lp_b_fee
//   and fee per liquidity of Gabox's locked position), read every ~5 minutes.
//   Gabox counts these from its first fee snapshot, so the adapter starts on
//   the first full day after it (TRADING_START).
// All amounts are in base units of each quote mint.
//   Gabox program: GaBoxR9nYcK1zeu8EvSJVHV3SrYpCFmvbh2MLgobMcUA
//   Fee claimer on every Gabox DBC config: 5WcPTEQ59UqpQzjZUPbU8QRGCbj7NeQNLDa7DbsLkLKT
//   DBC: dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN, DAMM v2: cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG

const API = "https://actions.gabox.fun/v1/stats/daily";
const TRADING_START = "2026-12-19";

interface PackQuote {
  quoteMint: string;
  volume: string;
  fees: string;
  protocolFees: string;
  referrerFees: string;
  creatorFees: string;
}

interface TradingQuote {
  quoteMint: string;
  curve: { fees: string; meteoraFees: string; referralFees: string; creatorFees: string; gaboxFees: string };
  graduated: { lpFees: string; protocolFees: string; gaboxFees: string };
}

interface DailyStats {
  date: string;
  complete: boolean;
  packsWithoutEvent: number;
  quotes: PackQuote[];
  trading: { countedFrom: number | null; complete: boolean; quotes: TradingQuote[] };
}

const LABELS = {
  PACK_FEES: "Pack Fees",
  CURVE_FEES: "Bonding Curve Trading Fees",
  LP_FEES: "DAMM v2 LP Fees",
  PACK_TO_GABOX: "Pack Fees To Gabox",
  PACK_TO_REFERRERS: "Pack Fees To Referrers",
  PACK_TO_CREATORS: "Pack Fees To Creators",
  CURVE_TO_GABOX: "Bonding Curve Fees To Gabox",
  CURVE_TO_CREATORS: "Bonding Curve Fees To Creators",
  CURVE_TO_METEORA: "Bonding Curve Fees To Meteora",
  CURVE_TO_REFERRALS: "Bonding Curve Fees To Referrals",
  LP_TO_GABOX: "DAMM v2 LP Fees To Gabox",
  LP_TO_OTHER_LPS: "DAMM v2 LP Fees To Other LPs",
  LP_PROTOCOL_TO_METEORA: "DAMM v2 Fees To Meteora",
};

const fetch = async (options: FetchOptions) => {
  const { data }: { data: DailyStats } = await httpGet(`${API}?date=${options.dateString}`);
  if (!data || data.date !== options.dateString) throw new Error(`gabox: no stats for ${options.dateString}`);
  if (!data.complete || !data.trading?.complete) throw new Error(`gabox: stats for ${options.dateString} are not complete yet`);
  if (data.packsWithoutEvent > 0) throw new Error(`gabox: ${data.packsWithoutEvent} packs on ${options.dateString} have no purchase event`);

  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const sum = (...xs: string[]) => xs.reduce((a, x) => a + BigInt(x), 0n);
  for (const q of data.quotes) {
    if (BigInt(q.fees) !== sum(q.protocolFees, q.referrerFees, q.creatorFees))
      throw new Error(`gabox: pack fee parts do not add up for ${q.quoteMint} on ${options.dateString}`);
    dailyVolume.add(q.quoteMint, q.volume);
    dailyFees.add(q.quoteMint, q.fees, LABELS.PACK_FEES);
    dailyRevenue.add(q.quoteMint, q.protocolFees, LABELS.PACK_TO_GABOX);
    dailyProtocolRevenue.add(q.quoteMint, q.protocolFees, LABELS.PACK_TO_GABOX);
    dailySupplySideRevenue.add(q.quoteMint, q.referrerFees, LABELS.PACK_TO_REFERRERS);
    dailySupplySideRevenue.add(q.quoteMint, q.creatorFees, LABELS.PACK_TO_CREATORS);
  }

  for (const t of data.trading.quotes) {
    const { curve, graduated } = t;
    if (BigInt(curve.fees) !== sum(curve.meteoraFees, curve.referralFees, curve.creatorFees, curve.gaboxFees))
      throw new Error(`gabox: curve fee parts do not add up for ${t.quoteMint} on ${options.dateString}`);
    if (BigInt(graduated.gaboxFees) > BigInt(graduated.lpFees))
      throw new Error(`gabox: Gabox LP fees exceed total LP fees for ${t.quoteMint} on ${options.dateString}`);
    dailyFees.add(t.quoteMint, curve.fees, LABELS.CURVE_FEES);
    dailyFees.add(t.quoteMint, graduated.lpFees, LABELS.LP_FEES);
    dailyFees.add(t.quoteMint, graduated.protocolFees, LABELS.LP_FEES);

    dailyRevenue.add(t.quoteMint, curve.gaboxFees, LABELS.CURVE_TO_GABOX);
    dailyRevenue.add(t.quoteMint, graduated.gaboxFees, LABELS.LP_TO_GABOX);
    dailyProtocolRevenue.add(t.quoteMint, curve.gaboxFees, LABELS.CURVE_TO_GABOX);
    dailyProtocolRevenue.add(t.quoteMint, graduated.gaboxFees, LABELS.LP_TO_GABOX);

    dailySupplySideRevenue.add(t.quoteMint, curve.creatorFees, LABELS.CURVE_TO_CREATORS);
    dailySupplySideRevenue.add(t.quoteMint, curve.meteoraFees, LABELS.CURVE_TO_METEORA);
    dailySupplySideRevenue.add(t.quoteMint, curve.referralFees, LABELS.CURVE_TO_REFERRALS);
    dailySupplySideRevenue.add(t.quoteMint, graduated.protocolFees, LABELS.LP_PROTOCOL_TO_METEORA);
    const otherLps = BigInt(graduated.lpFees) - BigInt(graduated.gaboxFees);
    if (otherLps > 0n) dailySupplySideRevenue.add(t.quoteMint, otherLps.toString(), LABELS.LP_TO_OTHER_LPS);
  }

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees,
    dailyRevenue,
    dailyProtocolRevenue,
    dailySupplySideRevenue,
  };
};

const methodology = {
  Volume: "Total value of packs bought on Gabox machines, including the pack fee.",
  Fees: "Pack fees, trading fees on Gabox coins' Meteora DBC bonding curves, and LP fees of their graduated Meteora DAMM v2 pools.",
  Revenue: "Gabox's part of pack fees, bonding curve fees (after the creator's share) and DAMM v2 LP fees from its locked liquidity.",
  ProtocolRevenue: "Gabox's part of pack fees, bonding curve fees (after the creator's share) and DAMM v2 LP fees from its locked liquidity.",
  SupplySideRevenue: "Pack fees to referrers and creators, bonding curve fees to creators, Meteora and referrals, DAMM v2 fees to Meteora and DAMM v2 LP fees to other LPs.",
};

const breakdownMethodology = {
  Fees: {
    [LABELS.PACK_FEES]: "Pack fee charged by the Gabox program on each pack purchase, read from the purchase event.",
    [LABELS.CURVE_FEES]: "Trading fees on the Meteora DBC bonding curves of Gabox coins.",
    [LABELS.LP_FEES]: "Trading fees of the Meteora DAMM v2 pools that Gabox coins graduated to (LP share plus Meteora's protocol share).",
  },
  Revenue: {
    [LABELS.PACK_TO_GABOX]: "Part of the pack fee sent to the Gabox platform admin.",
    [LABELS.CURVE_TO_GABOX]: "Gabox's partner share of bonding curve trading fees, after the creator's share.",
    [LABELS.LP_TO_GABOX]: "LP fees earned by Gabox's permanently locked liquidity in graduated pools.",
  },
  ProtocolRevenue: {
    [LABELS.PACK_TO_GABOX]: "Part of the pack fee sent to the Gabox platform admin.",
    [LABELS.CURVE_TO_GABOX]: "Gabox's partner share of bonding curve trading fees, after the creator's share.",
    [LABELS.LP_TO_GABOX]: "LP fees earned by Gabox's permanently locked liquidity in graduated pools.",
  },
  SupplySideRevenue: {
    [LABELS.PACK_TO_REFERRERS]: "Part of the pack fee paid to the buyer's referrer.",
    [LABELS.PACK_TO_CREATORS]: "Part of the pack fee paid to the machine's creator or fan coin launcher (older event versions).",
    [LABELS.CURVE_TO_CREATORS]: "Creator's share of bonding curve trading fees, by each machine's fee plan.",
    [LABELS.CURVE_TO_METEORA]: "Meteora DBC protocol fee.",
    [LABELS.CURVE_TO_REFERRALS]: "Referral part of the Meteora DBC protocol fee.",
    [LABELS.LP_PROTOCOL_TO_METEORA]: "Meteora DAMM v2 protocol fee.",
    [LABELS.LP_TO_OTHER_LPS]: "DAMM v2 LP fees earned by liquidity other than Gabox's locked position.",
  },
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.SOLANA],
  start: TRADING_START,
  doublecounted: true, // Gabox coins trade on Meteora DBC curves and DAMM v2 pools, also counted on Meteora's listings
  methodology,
  breakdownMethodology,
};

export default adapter;
