import { BPS, YEAR_MS, historyTx, orderedReads } from "./history";
import * as sdk from "@defillama/sdk";
import { decodePlutusData } from "../../helpers/cardano";

const cardano = sdk.chains.cardano;
type Output = Awaited<ReturnType<typeof cardano.getTxUtxos>>["inputs"][number];
type Market = {orderAddress:string; poolId: string; vault?: string; auth?: string; reserveBps?: number};
type Snapshot = {principal: bigint; interest: bigint; reserve: bigint};
const key = (o: Output) => o.tx_hash + ":" + o.output_index;

function snapshot(pool: Market, outputs: Map<string, Output>, time: number): Snapshot {
  const ids = new Set<string>();
  let principal = 0n, interest = 0n, reserve = 0n;
  for (const o of outputs.values()) {
    if (!o.inline_datum || !o.amount.some(a => a.unit === pool.auth && a.quantity === "1"))
      throw Error("Surf Lending: missing vault proof");
    const d = decodePlutusData(o.inline_datum);
    if (typeof d !== "object" || !("fields" in d) || d.constructor !== 0 || d.fields.length !== 9)
      throw Error("Surf Lending: invalid vault datum");
    const [ref, loan, , , , , rate, start, amount] = d.fields;
    if (typeof ref !== "object" || !("fields" in ref) || ref.fields.join(":") !== pool.poolId ||
        typeof loan !== "object" || !("fields" in loan) || loan.fields.length !== 2 ||
        typeof amount !== "bigint" || amount <= 0n || typeof rate !== "bigint" || rate < 0n ||
        typeof start !== "bigint" || start < 0n || ids.has(loan.fields.join(":")))
      throw Error("Surf Lending: invalid or duplicate loan");
    ids.add(loan.fields.join(":"));
    const elapsed = BigInt(time) * 1000n - start;
    const fee = elapsed > 0n ? amount * (rate * elapsed / YEAR_MS) / BPS : 0n;
    principal += amount;
    interest += fee;
    reserve += fee * BigInt(pool.reserveBps!) / BPS;
  }
  return { principal, interest, reserve };
}

async function pages<T>(path: string, params: Record<string, unknown>, empty: boolean) {
  const rows: T[] = [];
  for (let page = 1; ; page++) {
    const part = await cardano.blockfrost({ path, params: { ...params, page, count: 100 }, allowNotFound: page === 1 && empty });
    if (part === null && page === 1 && empty) return rows;
    if (!Array.isArray(part)) throw Error("Surf Lending: invalid vault page");
    rows.push(...part);
    if (part.length < 100) return rows;
  }
}

// Roll back vault changes in reverse chain order. One loan can move several
// times without its borrow ID changing. Do not count references or collateral.
type Boundary = {number: number; hash: string};
// Backfill newest first. Reuse only an exact adjacent boundary on the same
// chain and provider. A cold run always reconstructs from live UTxOs.
const boundaries = new Map<string, {at:number; hash:string; outputs:Map<string, Output>}>();
export async function openInterest(pool: Market, start: number, end: number, from: Boundary, to: Boundary) {
  if (!pool.vault || !pool.auth || pool.reserveBps === undefined) throw Error("Surf Lending: unsupported historical vault registry");
  const address = pool.vault;
  const id = cardano.getEndpoint() + "/" + pool.poolId;
  const saved = boundaries.get(id);
  const reuse = saved && to.hash && saved.at === end && saved.hash === to.hash;
  const current = reuse ? [...saved.outputs.values()] : await pages<Output>(`/addresses/${address}/utxos/${pool.auth}`, {}, true);
  const utxos = new Map<string, Output>();
  if (!reuse) for (const row of current) {
    const id = row.tx_hash + ":" + row.output_index;
    if (utxos.has(id)) throw Error("Surf Lending: duplicate unspent vault");
    utxos.set(id, row as Output);
  }
  if (reuse) for (const [k, v] of saved.outputs) utxos.set(k,v);
  const history = await pages<{tx_hash:string;block_height:number;block_time:number;tx_index:number}>(`/addresses/${address}/transactions`, { from:from.number, ...(reuse ? {to:to.number} : {}), order: "asc" }, !current.length);
  const rows = [...new Map(history.map(t => [t.tx_hash, t])).values()]
    .filter(t => t.block_time >= start && (!reuse || t.block_time < end)).sort((a,b) => b.block_height-a.block_height || b.tx_index-a.tx_index);
  const isVault = (o: Output) => o.address === address && o.amount.some(a => a.unit === pool.auth);
  const events: {tx: Awaited<ReturnType<typeof historyTx>>; time: number}[] = [];
  const inherited = {interest:0n,reserve:0n};
  let closing: Snapshot | undefined;
  const transactions = await orderedReads(rows, row => historyTx(row.tx_hash));
  for (const [i, row] of rows.entries()) {
    if (row.block_time < end && !closing) closing = snapshot(pool, utxos, end);
    const tx = transactions[i];
    if (row.block_time < end) {
      events.push({tx, time:row.block_time});
      // A migrated vault carries debt incurred before the reporting window.
      // A true origination consumes a borrow order. Updates spend a vault token.
      if (!tx.inputs.some(i => !i.collateral && !i.reference &&
          (i.address === pool.orderAddress || (i.address === address && isVault(i))))) {
        const issued = new Map<string, Output>();
        for (const o of tx.outputs) if (!o.collateral && isVault(o as Output))
          issued.set(String(o.output_index),o as Output);
        const prior = snapshot(pool, issued, start);
        inherited.interest += prior.interest;
        inherited.reserve += prior.reserve;
      }
    }
    for (const o of tx.outputs) {
      if (o.collateral || !isVault(o as Output)) continue;
      if (!utxos.delete(row.tx_hash + ":" + o.output_index)) throw Error("Surf Lending: vault history incomplete or changed");
    }
    for (const i of tx.inputs) {
      if (i.reference || i.collateral || !isVault(i)) continue;
      if (utxos.has(key(i))) throw Error("Surf Lending: conflicting vault spend");
      utxos.set(key(i), i);
    }
  }
  const remember = () => {
    if (from.hash && utxos.size) boundaries.set(id,{at:start, hash:from.hash, outputs:utxos});
  };
  return {remember, inherited, events, currentCount: current.length, opening: snapshot(pool, utxos, start), closing: closing ?? snapshot(pool, utxos, end)};
}
