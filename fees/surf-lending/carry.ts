import * as sdk from "@defillama/sdk";
import { decodePlutusData } from "../../helpers/cardano";
import { historyTx } from "./history";

type Tx = Awaited<ReturnType<typeof historyTx>>;
type Pool = {poolId: string; auth?: string; vault?: string; reserveBps?: number};
type Value = {principal: bigint; interest: bigint; reserve: bigint};
export type Settlement = {processor: string; principal: bigint; hash: string};
const cardano = sdk.chains.cardano;

// A vault can move to the operator long before settlement. Keep principal
// outstanding, freezing earned interest at collection. At settlement recognize
// only the difference between actual interest and this same carrying amount.
function collections(tx: Tx, p: Pool, at: number) {
  const token = (o: Tx["inputs"][number] | Tx["outputs"][number]) =>
    !o.collateral && o.amount.some(a => a.unit === p.auth && a.quantity === "1");
  const vaults = tx.inputs.filter(i => !i.reference && i.address === p.vault && token(i));
  const moves = new Map<string, Value>();
  if (!vaults.length) return moves;
  for (const o of tx.outputs.filter(o => token(o) && /^addr1[qv]/.test(o.address))) {
    if (!o.inline_datum || moves.has(o.address)) throw Error("Surf Lending: ambiguous processor");
    const loan = (datum: string) => {
      const d = decodePlutusData(datum);
      if (typeof d !== "object" || !("fields" in d) || d.constructor !== 0 || d.fields.length !== 9)
        throw Error("Surf Lending: invalid processor vault");
      const [ref, id,,,,,rate,start,principal] = d.fields;
      if (typeof ref !== "object" || !("fields" in ref) || ref.fields.join(":") !== p.poolId ||
          typeof id !== "object" || !("fields" in id) || id.fields.length !== 2 ||
          typeof principal !== "bigint" || principal <= 0n || typeof rate !== "bigint" || rate < 0n ||
          typeof start !== "bigint" || start < 0n) throw Error("Surf Lending: invalid processor terms");
      return {id: id.fields.join(":"), principal, rate, start};
    };
    const original = loan(o.inline_datum);
    const index = vaults.findIndex(i => i.inline_datum && loan(i.inline_datum).id === original.id);
    if (index < 0) throw Error("Surf Lending: unlinked processor vault");
    const {principal,rate,start} = loan(vaults.splice(index,1)[0].inline_datum!);
    if (principal !== original.principal) throw Error("Surf Lending: processor principal changed");
    const elapsed = BigInt(at) * 1000n - start;
    const interest = elapsed > 0n ? principal * (rate * elapsed / 31536000000n) / 10000n : 0n;
    moves.set(o.address,{ principal, interest, reserve: interest * BigInt(p.reserveBps!) / 10000n });
  }
  return moves;
}

export async function pendingDelta(p: Pool, events: {tx: Tx; time: number}[], settlements: Settlement[], start: number) {
  const delta = { principal: 0n, interest: 0n, reserve: 0n };
  const pending = new Map<string, Value>();
  for (const event of events) {
    for (const [address, value] of collections(event.tx,p,event.time)) {
      if (pending.has(address)) throw Error("Surf Lending: processor reused");
      pending.set(address,value);
    }
  }
  const used = new Set<string>();
  for (const {processor, principal, hash} of settlements) {
    if (used.has(processor)) throw Error("Surf Lending: duplicate settlement");
    used.add(processor);
    let value = pending.get(processor);
    if (!value) {
      // An earlier-day collection must be backed by the same processor,
      // vault token, pool, loan datum and exact repaid principal.
      const history = await cardano.getAddressTransactions({address:processor});
      if (!history.some(h => h.tx_hash === hash)) throw Error("Surf Lending: settlement history missing");
      for (const row of history.filter(h => h.block_time < start)) {
        const previous = collections(await historyTx(row.tx_hash),p,row.block_time).get(processor);
        if (!previous) continue;
        if (value) throw Error("Surf Lending: multiple prior collections");
        value = previous;
      }
      if (!value) throw Error("Surf Lending: no prior collection");
      delta.principal -= value.principal;
      delta.interest -= value.interest;
      delta.reserve -= value.reserve;
    }
    if (value.principal !== principal) throw Error("Surf Lending: settlement principal mismatch");
    pending.delete(processor);
  }
  for (const value of pending.values()) {
    delta.principal += value.principal;
    delta.interest += value.interest;
    delta.reserve += value.reserve;
  }
  return delta;
}
