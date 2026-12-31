import { createHash } from "crypto";
import { Balances } from "@defillama/sdk";
import fetchURL from "../utils/fetchURL";

const INDEXER_URL = "https://mainnet-idx.4160.nodely.dev";

export const ALGO_ASSET_ID = 0;

// Haystack Router (ORDER_ROUTER v4)
export const ROUTER_V4_APP_ID = 3757715482;
// ORDER_ROUTER v3, which served the router until 2026-11-05
export const ROUTER_V3_APP_ID = 3172554435;

// HayLaunch bonding-curve launchpad app and its account
export const HAYLAUNCH_APP_ID = 3452678093;
export const HAYLAUNCH_ADDRESS = "JM2AUDGBHZYIIN5MFP4VPKKAGJH27PWI3XXITX4UAHSQQ5ZL7BAGD72YOQ";

// Receives the protocol's share of every Haystack fee, and the router's referrer share when a swap has no referrer
export const PROTOCOL_FEE_ESCROW = "FJ2DSKGDEH66SDEHABYM35JMMDDVLMJFFYD5K6S2U7IIWKICMCGNIAWJ5Y";

type IndexerTxn = {
  id?: string;
  "tx-type": string;
  sender: string;
  note?: string;
  logs?: string[];
  "payment-transaction"?: { receiver: string; amount: number };
  "asset-transfer-transaction"?: { receiver: string; amount: number; "asset-id": number };
  "application-transaction"?: { "application-id": number; "application-args"?: string[] };
  "inner-txns"?: IndexerTxn[];
};

const toRFC3339 = (timestamp: number) => new Date(timestamp * 1000).toISOString();

export function addAsset(balances: Balances, assetId: number, amount: number | bigint, label?: string) {
  if (!amount) return;
  if (assetId === ALGO_ASSET_ID) balances.addCGToken("algorand", Number(amount) / 1e6, label);
  else balances.addToken(String(assetId), amount.toString(), label);
}

// after-time and before-time are both exclusive, so after-time is one second before the window start
async function* indexerTxns(query: string, startTimestamp: number, endTimestamp: number): AsyncGenerator<IndexerTxn> {
  const base = `${INDEXER_URL}/v2/transactions?${query}&after-time=${toRFC3339(startTimestamp - 1)}&before-time=${toRFC3339(endTimestamp)}&limit=1000`;
  const seen = new Set<string>();
  let nextToken: string | undefined = undefined;
  do {
    const response = await fetchURL(nextToken ? `${base}&next=${nextToken}` : base);
    const txns: IndexerTxn[] = response.transactions || [];
    for (const txn of txns) {
      if (txn.id && seen.has(txn.id)) continue;
      if (txn.id) seen.add(txn.id);
      yield txn;
    }
    nextToken = txns.length ? response["next-token"] : undefined;
  } while (nextToken);
}

export function walk(txn: IndexerTxn, fn: (txn: IndexerTxn) => void) {
  fn(txn);
  for (const inner of txn["inner-txns"] || []) walk(inner, fn);
}

export async function getTotalReceived(startTimestamp: number, endTimestamp: number, senderAccount: string, receiverAccount: string, assetId: number): Promise<number> {
  let received = 0;
  const query = `asset-id=${assetId}&address=${receiverAccount}&address-role=receiver`;
  for await (const root of indexerTxns(query, startTimestamp, endTimestamp)) {
    walk(root, (txn) => {
      const axfer = txn["asset-transfer-transaction"];
      if (!axfer || axfer.receiver !== receiverAccount || axfer["asset-id"] !== assetId) return;
      if (senderAccount !== "" && txn.sender !== senderAccount) return;
      received += axfer.amount;
    });
  }
  return received;
}

export function getAppCalls(appId: number, startTimestamp: number, endTimestamp: number): AsyncGenerator<IndexerTxn> {
  return indexerTxns(`application-id=${appId}`, startTimestamp, endTimestamp);
}

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

// base32 of the public key followed by the last 4 bytes of its SHA-512/256
function encodeAddress(publicKey: Buffer): string {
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

type RouterSwap = {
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

function decodeRouterSwap(logBase64: string): RouterSwap | undefined {
  const log = Buffer.from(logBase64, "base64");
  if (log.length !== SWAP_EVENT_LENGTH || log.subarray(0, 4).toString("hex") !== SWAP_EVENT_SELECTOR) return undefined;
  const u64 = (offset: number) => log.readBigUInt64BE(offset);
  return {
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

// Swap events of every v4 route call in a root txn, top-level or inner
export function routerSwapsIn(root: IndexerTxn): RouterSwap[] {
  const swaps: RouterSwap[] = [];
  walk(root, (txn) => {
    if (txn["application-transaction"]?.["application-id"] !== ROUTER_V4_APP_ID) return;
    for (const log of txn.logs || []) {
      const swap = decodeRouterSwap(log);
      if (swap) swaps.push(swap);
    }
  });
  return swaps;
}

// User_swap_finalize(asset,asset,uint64[10],uint64,uint64,account,account,account,uint64)void
const V3_FINALIZE_SELECTOR = Buffer.from("c890dc20", "hex").toString("base64");

// v3 logs no event: its finalize call's first two transfers pay 75% of the fee to the escrow, then 25% to the referrer
export function routerV3ReferrerFeesIn(root: IndexerTxn): { assetId: number; amount: number; referrer: string }[] {
  const fees: { assetId: number; amount: number; referrer: string }[] = [];
  walk(root, (txn) => {
    const app = txn["application-transaction"];
    if (app?.["application-id"] !== ROUTER_V3_APP_ID || app["application-args"]?.[0] !== V3_FINALIZE_SELECTOR) return;
    const transfers = (txn["inner-txns"] || []).filter((t) => t["tx-type"] === "pay" || t["tx-type"] === "axfer");
    const [toEscrow, toReferrer] = transfers.map((t) => {
      if (t["payment-transaction"]) return { assetId: ALGO_ASSET_ID, ...t["payment-transaction"] };
      const axfer = t["asset-transfer-transaction"]!;
      return { assetId: axfer["asset-id"], ...axfer };
    });
    if (toEscrow?.receiver !== PROTOCOL_FEE_ESCROW || !toReferrer || toReferrer.assetId !== toEscrow.assetId) return;
    fees.push({ assetId: toReferrer.assetId, amount: toReferrer.amount, referrer: toReferrer.receiver });
  });
  return fees;
}
