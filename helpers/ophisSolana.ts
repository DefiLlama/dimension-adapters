import { PromisePool } from "@supercharge/promise-pool";
import fetchURL, { httpGet } from "../utils/fetchURL";
import { base58Decode, findProgramAddress, getSignaturesForAddress, getTransaction, solanaRpc } from "./solana";

// Mainnet Ophis settlement and its initialized state. See the receipt verification in
// https://github.com/ophis-fi/ophis/blob/main/apps/rebate-indexer/src/solana/fills.ts
const PROGRAM = "BJZ5yma22Km3fsfrEEdZVGygdrcwoschb6uUNqQWaQ9h";
const STATE = "4Wk6R1t1KWEAKRZsFnJgdrWgoDjavFSBZwkm7RJHiyKg";
const FIRST_SIGNATURE = "2D77TXmCUc6RgPLeUVaWvzDHpL9fj1bT1UosZfUycJLErUVfyCU5QSWPhg7NPQajDAxZcJdDkhYSyGY2RmPH8qwn";
const SOL = "11111111111111111111111111111111";
const WSOL = "So11111111111111111111111111111111111111112";
// USDC and USDT in helpers/coreAssets.json under solana. Both have six decimals.
const STABLES = new Set(["EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"]);
const TRADES = "https://solana-mainnet.ophis.fi/solana-api/api/v2/trades";
type Fill = {
  slot: number; txSignature: string; instructionIndex: number; orderUid: string; owner: string;
  sellToken: string; buyToken: string; sellAmount: string; buyAmount: string;
  protocolFee: string | null; feeMint: string | null;
};
type Order = {
  owner: string; pda: string; signature: string; ix: number; slot: number; time: number;
  sold: bigint; bought: bigint; sellMint?: string; buyMint: string; fee?: bigint; nativeFee?: boolean;
};

// The SDK's public mainnet fallback has per-method quotas. Never interpret a throttled read as no trades.
async function readRpc<T>(request: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await request() } catch (error) {
      if (attempt === 3 || !/429|too many requests/i.test(String(error))) throw error;
      // Back off in ten-second steps to let a public RPC quota window clear.
      await new Promise(resolve => setTimeout(resolve, 10_000 * (attempt + 1)));
    }
  }
}

async function signaturesInDay(start: number, end: number) {
  const head = await readRpc(() => solanaRpc("getSlot", [{ commitment: "finalized" }]));
  const headTime = await readRpc(() => solanaRpc("getBlockTime", [head]));
  if (!Number.isSafeInteger(headTime) || headTime < end) throw new Error("ophis: Solana UTC day is still open");
  const matches = [];
  let before: string | undefined;
  while (true) {
    const page = await readRpc(() => getSignaturesForAddress({ address: PROGRAM, commitment: "finalized", limit: 1000, before }));
    for (const entry of page) {
      if (entry.blockTime == null) throw new Error("ophis: missing Solana signature time");
      if (!entry.err && entry.blockTime >= start && entry.blockTime < end) matches.push(entry);
    }
    const last = page.at(-1);
    if (last && (last.blockTime! < start || last.signature === FIRST_SIGNATURE)) return matches;
    if (!last || page.length < 1000 || last.signature === before) throw new Error("ophis: incomplete Solana program history");
    before = last.signature;
  }
}

async function ordersInReceipt(signature: string, slot: number, time: number): Promise<Order[]> {
  const tx = await readRpc(() => getTransaction({ signature, encoding: "json", commitment: "finalized", maxSupportedTransactionVersion: 1 }));
  if (!tx?.meta || tx.meta.err !== null || tx.slot !== slot || tx.blockTime !== time ||
      tx.transaction.signatures[0] !== signature) throw new Error("ophis: incomplete Solana transaction");
  const message = tx.transaction.message;
  const keys = [...message.accountKeys, ...(tx.meta.loadedAddresses?.writable ?? []), ...(tx.meta.loadedAddresses?.readonly ?? [])];
  const balances = [...(tx.meta.preTokenBalances ?? []), ...(tx.meta.postTokenBalances ?? [])];
  const orders: Order[] = [];
  for (const [ix, begin] of message.instructions.entries()) {
    if (keys[begin.programIdIndex] !== PROGRAM) continue;
    const data = Buffer.from(base58Decode(begin.data));
    if (data[0] !== 0 && data[0] !== 13) continue;
    const endIndex = data.readUInt16LE(1);
    const end = message.instructions[endIndex];
    if (endIndex <= ix || !end || keys[end.programIdIndex] !== PROGRAM || keys[begin.accounts[2]] !== STATE ||
        keys[end.accounts[1]] !== STATE) throw new Error("ophis: unpaired Solana settlement");
    const payout = Buffer.from(base58Decode(end.data));
    const actual = data[0] === 13;
    if (payout[0] !== (actual ? 14 : 1) || payout.readUInt16LE(1) !== ix || !data[11] || (actual && data[11] !== 1))
      throw new Error("ophis: unexpected Solana settlement layout");
    let source = 5, offset = 12 + data[11];
    for (let i = 0; i < data[11]; i++) {
      const pulls = data[12 + i];
      let sold = 0n;
      for (let j = 0; j < pulls; j++) sold += data.readBigUInt64LE(offset + 8 * j);
      const pda = keys[begin.accounts[source]];
      const balance = balances.find(b => b.accountIndex === begin.accounts[source + 1] && b.owner);
      const destination = actual ? end.accounts[6] : end.accounts[5 + 3 * i];
      const buyMint = balances.find(b => b.accountIndex === destination)?.mint ?? SOL;
      let owner = balance?.owner, bought: bigint, fee: bigint | undefined, nativeFee: boolean | undefined;
      if (actual) {
        const ret = tx.meta.returnData;
        if (ret?.programId !== PROGRAM || ret.data[1] !== "base64") throw new Error("ophis: missing realized settlement receipt");
        const proof = Buffer.from(ret.data[0], "base64");
        const tag = proof.subarray(0, 8).toString();
        const length = { OPHISRC3: 80, OPHISRC4: 88, OPHISRC5: 96 }[tag];
        if (proof.length !== length || !proof.subarray(8, 40).equals(Buffer.from(base58Decode(pda))))
          throw new Error("ophis: invalid realized settlement receipt");
        bought = proof.readBigUInt64LE(72);
        nativeFee = tag === "OPHISRC5";
        fee = nativeFee ? proof.readBigUInt64LE(88) : proof.readBigUInt64LE(56) + proof.readBigUInt64LE(64);
        if (tag !== "OPHISRC3") {
          sold = proof.readBigUInt64LE(80);
          owner = keys[end.accounts[8]];
        }
      } else {
        bought = payout.readBigUInt64LE(3 + data[11] + 8 * i);
      }
      if (!owner || !pda) throw new Error("ophis: missing settlement owner or order");
      if (owner !== STATE) orders.push({ owner, pda, signature, ix, slot, time, sold, bought, sellMint: balance?.mint, buyMint, fee, nativeFee });
      source += 3 + pulls;
      offset += 8 * pulls;
    }
  }
  return orders;
}

async function fillsForOwner(owner: string, orders: Order[]) {
  const expected = new Map(orders.map(o => [[o.signature, o.ix, o.pda].join(":"), o]));
  const fills: { order: Order; fill: Fill }[] = [];
  const firstSlot = Math.min(...orders.map(o => o.slot));
  for (let offset = 0; expected.size; offset += 50) {
    const page: Fill[] = await fetchURL(`${TRADES}?owner=${owner}&offset=${offset}&limit=50`);
    if (!Array.isArray(page)) throw new Error("ophis: invalid public Solana trade history");
    for (const fill of page) {
      if (fill.slot < firstSlot || !orders.some(o => o.signature === fill.txSignature && o.ix === fill.instructionIndex)) continue;
      if (!/^0x[0-9a-f]{64}$/i.test(fill.orderUid)) throw new Error("ophis: invalid Solana order UID");
      const [pda] = findProgramAddress([Buffer.from("settlement v0.5    "), Buffer.from(fill.orderUid.slice(2), "hex"), Buffer.from("order")], PROGRAM);
      const key = [fill.txSignature, fill.instructionIndex, pda].join(":");
      const order = expected.get(key);
      if (!order) continue;
      const canonical = (mint: string) => mint === SOL ? WSOL : mint;
      if (fill.owner !== owner || fill.slot !== order.slot || BigInt(fill.sellAmount) !== order.sold ||
          BigInt(fill.buyAmount) !== order.bought || canonical(fill.buyToken) !== canonical(order.buyMint) ||
          (order.sellMint && canonical(fill.sellToken) !== canonical(order.sellMint)) ||
          (order.fee !== undefined && fill.protocolFee !== null && String(order.fee) !== fill.protocolFee))
        throw new Error("ophis: public trade differs from its finalized Solana receipt");
      if (order.fee !== undefined) {
        const feeMint = order.nativeFee ? SOL : fill.buyToken;
        if (fill.feeMint && canonical(fill.feeMint) !== canonical(feeMint)) throw new Error("ophis: incorrect Solana fee mint");
        fills.push({ order, fill: { ...fill, protocolFee: String(order.fee), feeMint } });
      } else {
        fills.push({ order, fill });
      }
      expected.delete(key);
    }
    if (!page.length || page.length < 50 || page.at(-1)!.slot < firstSlot) break;
  }
  if (expected.size) throw new Error("ophis: missing public trade for a finalized order");
  return fills;
}

// An unavailable valuation invalidates that metric for the day, never the independent settlement counts.
export function addOphisUsd(total: number | null, amount: number | null): number | null {
  if (total === null || amount === null || !Number.isFinite(total + amount)) return null;
  return total + amount;
}

async function fetchSolanaDay(date: string) {
  const start = Date.parse(date + "T00:00:00Z") / 1000;
  const signatures = await signaturesInDay(start, start + 24 * 60 * 60);
  const owners = new Map<string, Order[]>();
  // Bound requests to the public RPC and orderbook. A failed page invalidates the day.
  const receipts = await PromisePool.withConcurrency(2).for(signatures)
    .process(({ signature, slot, blockTime }) => ordersInReceipt(signature, slot, blockTime!));
  if (receipts.errors.length) throw receipts.errors[0];
  for (const order of receipts.results.flat()) {
    if (!owners.has(order.owner)) owners.set(order.owner, []);
    owners.get(order.owner)!.push(order);
  }
  const matches = await PromisePool.withConcurrency(2).for([...owners])
    .process(([owner, orders]) => fillsForOwner(owner, orders));
  if (matches.errors.length) throw matches.errors[0];
  let volumeUsd: number | null = 0, feesUsd: number | null = 0, trades = 0;
  const transactions = new Set<string>();
  // One deadline across all pricing calls so a stalled service cannot hold verified counts indefinitely.
  const priceDeadline = AbortSignal.timeout(15_000);
  const values = await PromisePool.withConcurrency(3).for(matches.results.flat())
    .process(async ({ order, fill }) => {
      const stableSide = STABLES.has(fill.sellToken) || STABLES.has(fill.buyToken);
      const mints = (stableSide ? [fill.feeMint] : [fill.sellToken, fill.buyToken, fill.feeMint])
        .filter((m): m is string => !!m);
      const token = (m: string) => "solana:" + (m === SOL ? WSOL : m);
      const requested = [...new Set(mints.filter(m => !STABLES.has(m)).map(token))];
      let prices: Record<string, { decimals: number; price: number; timestamp: number }> = {};
      if (requested.length) {
        // A missing quote invalidates only amounts that need it. Never synthesize a zero.
        // Match the four-hour request window with a timestamp check on each returned quote.
        const url = `https://coins.llama.fi/prices/historical/${order.time}/${requested.join(",")}?searchWidth=4h`;
        const response = await httpGet(url, { signal: priceDeadline }).catch(() => undefined);
        if (response?.coins && typeof response.coins === "object" && !Array.isArray(response.coins)) {
          prices = response.coins;
        } else {
          console.warn(`ophis: unavailable Solana historical prices on ${date} at ${order.time}`);
        }
      }
      const usd = (mint: string, atoms: string): number | null => {
        if (atoms === "0") return 0;
        if (STABLES.has(mint)) return Number(atoms) / 1e6;
        const price = prices[token(mint)];
        if (!price || !Number.isInteger(price.decimals) || price.decimals < 0 || price.decimals > 255 ||
            !(price.price > 0) || !Number.isFinite(price.price) || !Number.isFinite(price.timestamp) || Math.abs(price.timestamp - order.time) > 4 * 60 * 60) return null;
        return Number(atoms) * price.price / 10 ** price.decimals;
      };
      const volume = STABLES.has(fill.buyToken) && !STABLES.has(fill.sellToken)
        ? usd(fill.buyToken, fill.buyAmount) : usd(fill.sellToken, fill.sellAmount) ?? usd(fill.buyToken, fill.buyAmount);
      const fee = typeof fill.protocolFee === "string" && /^\d{1,20}$/.test(fill.protocolFee) && fill.feeMint
        ? usd(fill.feeMint, fill.protocolFee) : null;
      return { volume, fee, signature: order.signature };
    });
  if (values.errors.length) throw values.errors[0];
  for (const { volume, fee, signature } of values.results) {
    feesUsd = addOphisUsd(feesUsd, fee);
    volumeUsd = addOphisUsd(volumeUsd, volume);
    trades++;
    transactions.add(signature);
  }
  return { chainId: -1, volumeUsd, feesUsd, revenueUsd: feesUsd, supplySideRevenueUsd: 0,
    trades, transactions: transactions.size, users: owners.size };
}

const cache = new Map<string, { until: number; data: ReturnType<typeof fetchSolanaDay> }>();
export function fetchOphisSolanaDay(date: string) {
  const now = Date.now();
  for (const [key, entry] of cache) if (entry.until <= now) cache.delete(key);
  const prev = cache.get(date);
  if (prev) return prev.data;
  const data = fetchSolanaDay(date);
  // Match the five-minute EVM cache to allow price repairs on the next refresh.
  cache.set(date, { until: now + 5 * 60_000, data });
  data.catch(() => { if (cache.get(date)?.data === data) cache.delete(date) });
  return data;
}
