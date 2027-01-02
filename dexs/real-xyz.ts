import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";
import { fetchURLAutoHandleRateLimit } from "../utils/fetchURL";

// REAL (https://real.xyz) is a USDT-margined order book perps DEX. Orders are matched by REAL's sequencer and
// every trade is settled on IOTA through account::trade_v2, so the venue is keyed as IOTA rather than off_chain.
// Endpoints come from the team's public SDK: https://github.com/realmarkets/rust-sdk (networks/src/lib.rs).
//
// The indexer is used instead of the on-chain `Traded` events because busy days settle ~100k trades, and each trade
// emits two events (one per side). API rows carry `settlement_tx_hash`, so any row can be checked on IOTA, e.g. trade
// 330865 (1.581 ZEC at 795.49): https://explorer.iota.org/txblock/DXEnvWrBe555HFp4Kz3KoijAwEuVJpcydQz5XzWcZZN
// On-chain objects, if the API ever disappears:
//   exchange 0xc2eb80d2571506d7bb949e274dbb4180f53bbdec9aab841d57b6fbcaaf497726
//   vault    0xce941d9171b75780315a19af37e6381f76ec902cc6b3e2b3c774431730bb9d6c
const API = "https://indexer.api.real.xyz/api/v1";
const PAGE_SIZE = 1000; // API maximum

const LABELS = {
  FEES_TO_PROTOCOL: "Trading Fees To Protocol",
  MAKER_REBATES: "Maker Rebates",
  REFERRAL_COMMISSIONS: "Referral Commissions",
};

interface Trade {
  id: string;
  market_id: string;
  price: string;
  volume: string; // base units
  trade_type: string;
  buyer_fee_paid: string; // signed from the account's side: negative = charged, positive = rebate received
  seller_fee_paid: string;
  created_at_ms: number;
}

interface BalanceUpdate {
  value: string;
  updated_at_ms: number;
}

async function forEachRow(path: string, filters: Record<string, string>, callback: (row: any) => void) {
  let cursor: string | null = null;
  do {
    const params = new URLSearchParams({ "p[s]": String(PAGE_SIZE), "p[o]": "asc", ...filters });
    if (cursor) params.set("p[c]", cursor);
    const { data, pagination } = await fetchURLAutoHandleRateLimit(`${API}/${path}?${params}`);
    data.forEach(callback);
    cursor = pagination.next_cursor;
  } while (cursor);
}

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const from = options.startTimestamp * 1000;
  const to = options.endTimestamp * 1000;

  let volume = 0;
  let fees = 0;
  let rebates = 0;
  let commissions = 0;

  // One row per trade, not one per side, so this is taker volume only.
  // Trade ids restart in every market: do not dedupe rows on `id` alone.
  await forEachRow("trades", { "f[created_at_from_ms]": String(from), "f[created_at_to_ms]": String(to) }, (trade: Trade) => {
    if (trade.created_at_ms < from || trade.created_at_ms >= to) return;

    const sideFees = [Number(trade.buyer_fee_paid), Number(trade.seller_fee_paid)];
    for (const fee of sideFees) {
      if (fee < 0) fees -= fee;
      else rebates += fee;
    }

    // Liquidations and market settlements are not trading volume.
    if (trade.trade_type !== "Normal") return;
    // Trades where neither side was charged or rebated anything are left out as likely wash or test volume. On
    // 2026-12-10 they were 98% of the notional, most of it between the same two accounts.
    if (sideFees.every((fee) => fee === 0)) return;

    volume += Number(trade.price) * Number(trade.volume);
  });

  // Referrers are paid in batches, so a commission can land in a later hour than the trades it comes from.
  await forEachRow("balance-updates", {
    "f[types]": "ReferralCommission",
    "f[updated_at_from_ms]": String(from),
    "f[updated_at_to_ms]": String(to),
  }, (update: BalanceUpdate) => {
    if (update.updated_at_ms < from || update.updated_at_ms >= to) return;
    commissions += Number(update.value);
  });

  // Prices, fees and margin are all denominated in USDT
  dailyVolume.addCGToken("tether", volume);
  dailyFees.addCGToken("tether", fees, METRIC.TRADING_FEES);
  dailySupplySideRevenue.addCGToken("tether", rebates, LABELS.MAKER_REBATES);
  dailySupplySideRevenue.addCGToken("tether", commissions, LABELS.REFERRAL_COMMISSIONS);
  dailyRevenue.addCGToken("tether", fees - rebates - commissions, LABELS.FEES_TO_PROTOCOL);

  return { dailyVolume, dailyFees, dailyRevenue, dailySupplySideRevenue };
};

const methodology = {
  Volume: "Notional value of perpetual trades matched on REAL's order book, counted once per trade. Excludes liquidations, market settlements, and trades where neither side paid or received a fee.",
  Fees: "Trading fees charged to takers and makers, before maker rebates and referral commissions.",
  Revenue: "Trading fees left after maker rebates and referral commissions.",
  SupplySideRevenue: "Rebates paid to makers and commissions paid to referrers.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.TRADING_FEES]: "Trading fees charged to takers and makers on every trade, before maker rebates.",
  },
  Revenue: {
    [LABELS.FEES_TO_PROTOCOL]: "Trading fees left after maker rebates and referral commissions.",
  },
  SupplySideRevenue: {
    [LABELS.MAKER_REBATES]: "Rebates paid to makers on filled orders.",
    [LABELS.REFERRAL_COMMISSIONS]: "Share of trading fees paid to the accounts that referred the traders.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.IOTA],
  start: "2026-09-28", // first mainnet trade: 2026-09-28 16:45 UTC
  // Referral commissions are paid in batches, so they can exceed the net fees of a quiet hour.
  allowNegativeValue: true,
  methodology,
  breakdownMethodology,
};

export default adapter;
