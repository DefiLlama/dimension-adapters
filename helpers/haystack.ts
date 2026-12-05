// Haystack (hay.app) on Algorand: indexer reads shared by the Haystack fees and Haystack Router adapters
import { createHash } from "crypto";
import { Balances } from "@defillama/sdk";
import fetchURL from "../utils/fetchURL";

export const INDEXER_URL = "https://mainnet-idx.4160.nodely.dev";

// Haystack Router (ORDER_ROUTER v4) app and its account
export const ROUTER_V4_APP_ID = 3757715482;
export const ROUTER_V4_ADDRESS = "3IMNKFHT7BIUBIV57Y4VYQJM4BLXXWPKWY3CUN4QOIQ33CYJAVWKUDQF3Q";

// The router before v4 (ORDER_ROUTER v3, created 2025-08-15), which served the router API until 2026-11-05
export const ROUTER_V3_APP_ID = 3172554435;

// HayLaunch bonding-curve launchpad app and its account
export const HAYLAUNCH_APP_ID = 3452678093;
export const HAYLAUNCH_ADDRESS = "JM2AUDGBHZYIIN5MFP4VPKKAGJH27PWI3XXITX4UAHSQQ5ZL7BAGD72YOQ";

// Escrow that receives the protocol's share of every Haystack fee (and the router's referrer share when a swap has
// no referrer)
export const PROTOCOL_FEE_ESCROW = "FJ2DSKGDEH66SDEHABYM35JMMDDVLMJFFYD5K6S2U7IIWKICMCGNIAWJ5Y";

// The parts of an indexer transaction these adapters read. Amounts are JSON numbers: the indexer's JSON can't carry a
// uint64 above 2^53 exactly, so only amounts decoded from logs are exact (bigint).
export type IndexerTxn = {
  id?: string;
  "tx-type": string;
  sender: string;
  fee?: number;
  note?: string;
  group?: string;
  "intra-round-offset"?: number;
  logs?: string[];
  "payment-transaction"?: { receiver: string; amount: number; "close-remainder-to"?: string };
  "asset-transfer-transaction"?: { receiver: string; amount: number; "asset-id": number; "close-to"?: string };
  "application-transaction"?: { "application-id": number; "application-args"?: string[] };
  "inner-txns"?: IndexerTxn[];
};

const toRFC3339 = (timestamp: number) => new Date(timestamp * 1000).toISOString();

// Adds base units of an Algorand asset; asset 0 is ALGO (6 decimals), which the gas token key leaves unpriced
export function addAsset(balances: Balances, assetId: number, amount: number | bigint, label?: string) {
  if (!amount) return;
  if (assetId === 0) balances.addCGToken("algorand", Number(amount) / 1e6, label);
  else balances.addToken(String(assetId), amount.toString(), label);
}

// Every root transaction (with its inner transactions) the indexer returns for a query in [start, end). The indexer's
// after-time and before-time are both exclusive, so after-time is a second before the start: a block on the window's
// first second is counted here, and one on its end in the next window.
async function* indexerTxns(query: string, startTimestamp: number, endTimestamp: number): AsyncGenerator<IndexerTxn> {
  const base = `${INDEXER_URL}/v2/transactions?${query}&after-time=${toRFC3339(startTimestamp - 1)}&before-time=${toRFC3339(endTimestamp)}&limit=1000`;
  const seen = new Set<string>();
  let nextToken: string | undefined = undefined;
  do {
    const response = await fetchURL(nextToken ? `${base}&next=${nextToken}` : base);
    const txns: IndexerTxn[] = response.transactions || [];
    for (const txn of txns) {
      // a root with several matching inner txns could be returned more than once
      if (txn.id && seen.has(txn.id)) continue;
      if (txn.id) seen.add(txn.id);
      yield txn;
    }
    nextToken = txns.length ? response["next-token"] : undefined;
  } while (nextToken);
}

// Calls a txn and each of its inner txns, at any depth
export function walk(txn: IndexerTxn, fn: (txn: IndexerTxn) => void) {
  fn(txn);
  for (const inner of txn["inner-txns"] || []) walk(inner, fn);
}

// Total of an asset transferred to receiver in [start, end] (by sender, when given), top-level and inner transfers
export async function getTotalReceived(startTimestamp: number, endTimestamp: number, senderAccount: string, receiverAccount: string, assetId: number): Promise<number> {
  let received = 0;
  const query = `asset-id=${assetId}&address=${receiverAccount}&address-role=receiver`;
  for await (const root of indexerTxns(query, startTimestamp, endTimestamp)) {
    walk(root, (txn) => {
      const axfer = txn["asset-transfer-transaction"];
      if (!axfer || axfer.receiver !== receiverAccount || axfer["asset-id"] !== assetId) return;
      if (senderAccount !== "" && txn.sender !== senderAccount) return;
      if (typeof axfer.amount === "number") received += axfer.amount;
    });
  }
  return received;
}

// Root transactions calling an app, at any depth, in [start, end]
export function getAppCalls(appId: number, startTimestamp: number, endTimestamp: number): AsyncGenerator<IndexerTxn> {
  return indexerTxns(`application-id=${appId}`, startTimestamp, endTimestamp);
}

// Top-level ALGO payments to an account in [start, end]
export async function getPaymentsTo(receiver: string, startTimestamp: number, endTimestamp: number): Promise<IndexerTxn[]> {
  const payments: IndexerTxn[] = [];
  for await (const txn of indexerTxns(`address=${receiver}&address-role=receiver&tx-type=pay`, startTimestamp, endTimestamp)) {
    if (txn["tx-type"] === "pay" && txn["payment-transaction"]?.receiver === receiver) payments.push(txn);
  }
  return payments;
}

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

// An Algorand address from its 32-byte public key: base32 of the key and the last 4 bytes of its SHA-512/256
export function encodeAddress(publicKey: Buffer): string {
  const checksum = createHash("sha512-256").update(publicKey).digest().subarray(28);
  const bytes = Buffer.concat([publicKey, checksum]);
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

// A v4 Swap event; amounts are uint64 base units, kept exact
export type RouterSwap = {
  assetIn: number;
  assetOut: number;
  type: number;
  amount: bigint;
  amountIn: bigint;
  outDelta: bigint;
  delivered: bigint;
  refundSwapped: bigint;
  refunded: bigint;
  algoReturned: bigint;
  treasuryFee: bigint;
  referrerFee: bigint;
  sender: string;
  beneficiary: string;
  referrer: string;
};

// ARC-28 Swap(uint64,uint64,uint8,uint64,uint64,uint64,uint64,uint64,uint64,uint64,uint64,uint64,address,address,address)
const SWAP_EVENT_SELECTOR = "6d221c27";
const SWAP_EVENT_LENGTH = 4 + 11 * 8 + 1 + 3 * 32;

// The Swap event a v4 route call logs, if this log is one
export function decodeRouterSwap(logBase64: string): RouterSwap | undefined {
  const log = Buffer.from(logBase64, "base64");
  if (log.length !== SWAP_EVENT_LENGTH || log.subarray(0, 4).toString("hex") !== SWAP_EVENT_SELECTOR) return undefined;
  const u64 = (offset: number) => log.readBigUInt64BE(offset);
  return {
    // asset IDs stay below 2^53
    assetIn: Number(u64(4)),
    assetOut: Number(u64(12)),
    type: log[20],
    amount: u64(21),
    amountIn: u64(29),
    outDelta: u64(37),
    delivered: u64(45),
    refundSwapped: u64(53),
    refunded: u64(61),
    algoReturned: u64(69),
    treasuryFee: u64(77),
    referrerFee: u64(85),
    sender: encodeAddress(log.subarray(93, 125)),
    beneficiary: encodeAddress(log.subarray(125, 157)),
    referrer: encodeAddress(log.subarray(157, 189)),
  };
}

// Each route call to the v4 router in a root txn (top-level or inner), with its decoded Swap event
export function routerSwapsIn(root: IndexerTxn): { call: IndexerTxn; swap: RouterSwap }[] {
  const swaps: { call: IndexerTxn; swap: RouterSwap }[] = [];
  walk(root, (txn) => {
    if (txn["application-transaction"]?.["application-id"] !== ROUTER_V4_APP_ID) return;
    for (const log of txn.logs || []) {
      const swap = decodeRouterSwap(log);
      if (swap) swaps.push({ call: txn, swap });
    }
  });
  return swaps;
}

// User_swap_finalize(asset,asset,uint64[10],uint64,uint64,account,account,account,uint64)void
const V3_FINALIZE_SELECTOR = Buffer.from("c890dc20", "hex").toString("base64");

export type RouterFeePayment = { assetId: number; amount: number; referrer: string };

// The referrer's fee of each v3 swap in a root txn. v3 logs no event: its User_swap_finalize call, after an op-up app
// call, pays the fee in its first two transfers, 75% to the protocol fee escrow, then 25% to the referrer (the escrow
// too when the swap has none), in the output asset.
export function routerV3ReferrerFeesIn(root: IndexerTxn): RouterFeePayment[] {
  const fees: RouterFeePayment[] = [];
  walk(root, (txn) => {
    const app = txn["application-transaction"];
    if (app?.["application-id"] !== ROUTER_V3_APP_ID || app["application-args"]?.[0] !== V3_FINALIZE_SELECTOR) return;
    const transfers = (txn["inner-txns"] || []).filter((t) => t["tx-type"] === "pay" || t["tx-type"] === "axfer");
    const [treasury, referrer] = transfers;
    const paid = (t?: IndexerTxn) => {
      if (t?.["payment-transaction"]) return { assetId: 0, ...t["payment-transaction"] };
      if (t?.["asset-transfer-transaction"]) return { assetId: t["asset-transfer-transaction"]["asset-id"], ...t["asset-transfer-transaction"] };
      return undefined;
    };
    const toTreasury = paid(treasury);
    const toReferrer = paid(referrer);
    if (toTreasury?.receiver !== PROTOCOL_FEE_ESCROW || !toReferrer || toReferrer.assetId !== toTreasury.assetId) return;
    fees.push({ assetId: toReferrer.assetId, amount: toReferrer.amount, referrer: toReferrer.receiver });
  });
  return fees;
}
