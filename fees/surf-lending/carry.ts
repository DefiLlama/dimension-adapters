import * as sdk from "@defillama/sdk";
import { decodePlutusData } from "../../helpers/cardano";
import { BPS, YEAR_MS, historyTx, orderedReads } from "./history";

type Tx = Awaited<ReturnType<typeof historyTx>>;
type Pool = {poolId: string; auth?: string; vault?: string; reserveBps?: number};
type Value = {principal: bigint; interest: bigint; reserve: bigint};
export type Settlement = {source: Tx["inputs"][number]; principal: bigint; hash: string};
const cardano = sdk.chains.cardano;

function loan(p: Pool, datum: string) {
  const d = decodePlutusData(datum);
  if (typeof d !== "object" || !("fields" in d) || d.constructor !== 0 || d.fields.length !== 9)
    throw Error("Surf Lending: invalid processor vault");
  const [ref, id,owner,,,,rate,start,principal] = d.fields;
  if (typeof ref !== "object" || !("fields" in ref) || ref.fields.join(":") !== p.poolId ||
      typeof id !== "object" || !("fields" in id) || id.constructor !== 0 || id.fields.length !== 2 ||
      typeof id.fields[0] !== "string" || id.fields[0].length !== 64 || typeof id.fields[1] !== "bigint" || id.fields[1] < 0n ||
      typeof owner !== "string" || owner.length !== 56 ||
      typeof principal !== "bigint" || principal <= 0n || typeof rate !== "bigint" || rate < 0n ||
      typeof start !== "bigint" || start < 0n) throw Error("Surf Lending: invalid processor terms");
  return {owner, id: id.fields.join(":"), principal, rate, start};
}

type Ref = {tx_hash: string; output_index: number};
const keyAddress = (address: string) => /^addr1[qv]/.test(address);
function token(o: Tx["inputs"][number] | Tx["outputs"][number], p: Pool) {
  return !!p.auth && !o.collateral && o.amount.some(a => a.unit === p.auth && a.quantity === "1");
}

// Follow the exact vault token backwards. Swap/change outputs can lose the
// inline datum. Never infer provenance from a processor address alone.
async function origin(p: Pool, address: string, ref: Ref, path?: Tx[]) {
  // Bound upstream work on unexpected token churn. Never guess on exhaustion.
  for (let hop = 0; hop < 32; hop++) {
    const tx = await historyTx(ref.tx_hash);
    const out = tx.outputs.find(o => o.output_index === ref.output_index);
    if (!out || out.address !== address || !token(out,p)) return;
    const inputs = tx.inputs.filter(i => !i.reference && token(i,p));
    const previous = inputs.filter(i => i.address === address);
    if (previous.length === 1 && inputs.length === 1) {
      path?.push(tx);
      ref = previous[0];
      continue;
    }
    if (!out.inline_datum) return;
    const copied = loan(p,out.inline_datum);
    const originals = inputs.filter(i => i.address === p.vault && i.inline_datum)
      .map(i => loan(p,i.inline_datum!)).filter(v => v.id === copied.id);
    if (originals.length !== 1 || originals[0].principal !== copied.principal ||
        originals[0].owner !== copied.owner) return;
    return {...originals[0], ref};
  }
  throw Error("Surf Lending: processor token history too deep");
}

export async function processorPayment(p: Pool, hash: string, address: string,
  spender: string, id: string, owner: string, index: number) {
  const tx = await historyTx(spender);
  const spent = tx.inputs.filter(i => !i.reference && !i.collateral && i.address === address);
  if (!spent.some(i => i.tx_hash === hash && i.output_index === index)) return false;
  const vault = spent.filter(i => token(i,p));
  if (vault.length !== 1 || vault[0].tx_hash === hash) return false;
  const original = await origin(p,address,vault[0]);
  return original?.id === id && original.owner === owner;
}

// Called only on a cold read with an empty vault set but nonzero NFT debt.
// Live principal is a stock, not the reporting window's pending delta.
export async function verifyPending(p: Pool, borrowed: bigint) {
  if (borrowed === 0n) return;
  if (!p.auth || !p.vault) throw Error("Surf Lending: missing vault registry");
  const asset = p.auth;
  const holders = await cardano.getAssetAddresses({assetId:asset});
  const loans = new Set<string>();
  let total = 0n;
  const verified = await orderedReads(holders, async ({address,quantity}) => {
    if (!keyAddress(address) || quantity !== "1") throw Error("Surf Lending: unexpected live vault holder");
    const rows = await cardano.getAddressUtxosByAsset({address,asset});
    if (rows.length !== 1 || rows[0].address !== address ||
        !rows[0].amount.some(a => a.unit === p.auth && a.quantity === "1"))
      throw Error("Surf Lending: missing processor token");
    return origin(p,address,rows[0]);
  });
  for (const v of verified) {
    if (!v || loans.has(v.id)) throw Error("Surf Lending: unverified pending loan");
    loans.add(v.id);
    total += v.principal;
  }
  if (total !== borrowed) throw Error("Surf Lending: missing live vaults");
}

// A vault can move to the operator long before settlement. Keep principal
// outstanding, freezing earned interest at collection. At settlement recognize
// only the difference between actual interest and this same carrying amount.
const collectionKey = (hash: string, index: number) => hash + ":" + index;
function collections(tx: Tx, p: Pool, at: number) {
  const vaults = tx.inputs.filter(i => !i.reference && i.address === p.vault && token(i,p));
  const moves = new Map<string, Value>();
  if (!vaults.length) return moves;
  for (const o of tx.outputs.filter(o => token(o,p) && keyAddress(o.address))) {
    const key = collectionKey(tx.hash,o.output_index);
    if (!o.inline_datum || moves.has(key)) throw Error("Surf Lending: ambiguous processor");
    const original = loan(p,o.inline_datum);
    const index = vaults.findIndex(i => i.inline_datum && loan(p,i.inline_datum).id === original.id);
    if (index < 0) throw Error("Surf Lending: unlinked processor vault");
    const {principal,rate,start,owner} = loan(p,vaults.splice(index,1)[0].inline_datum!);
    if (owner !== original.owner || principal !== original.principal) throw Error("Surf Lending: processor terms changed");
    const elapsed = BigInt(at) * 1000n - start;
    const interest = elapsed > 0n ? principal * (rate * elapsed / YEAR_MS) / BPS : 0n;
    moves.set(key,{ principal, interest, reserve: interest * BigInt(p.reserveBps!) / BPS });
  }
  return moves;
}

export async function pendingDelta(p: Pool, events: {tx: Tx; time: number}[], settlements: Settlement[], start: number) {
  const delta = { principal: 0n, interest: 0n, reserve: 0n };
  const pending = new Map<string, Value>();
  for (const event of events) {
    for (const [key, value] of collections(event.tx,p,event.time)) {
      if (pending.has(key)) throw Error("Surf Lending: duplicate collection");
      pending.set(key,value);
    }
  }
  const used = new Set<string>();
  for (const {source, principal, hash} of settlements) {
    // Addresses and even principal amounts can repeat. Follow the spent
    // token through processor change to the exact collection output.
    const original = await origin(p,source.address,source);
    if (!original) throw Error("Surf Lending: unverified settlement");
    const {tx_hash,output_index} = original.ref;
    const key = collectionKey(tx_hash,output_index);
    if (used.has(key)) throw Error("Surf Lending: duplicate settlement");
    used.add(key);
    let value = pending.get(key);
    if (!value) {
      const history = await cardano.getAddressTransactions({address:source.address});
      if (!history.some(h => h.tx_hash === hash)) throw Error("Surf Lending: settlement history missing");
      const prior = history.filter(h => h.tx_hash === tx_hash && h.block_time < start);
      if (prior.length !== 1) throw Error("Surf Lending: missing or ambiguous prior collection");
      value = collections(await historyTx(tx_hash),p,prior[0].block_time).get(key);
      if (!value) throw Error("Surf Lending: no prior collection");
      delta.principal -= value.principal;
      delta.interest -= value.interest;
      delta.reserve -= value.reserve;
    }
    if (value.principal !== principal) throw Error("Surf Lending: settlement principal mismatch");
    pending.delete(key);
  }
  for (const value of pending.values()) {
    delta.principal += value.principal;
    delta.interest += value.interest;
    delta.reserve += value.reserve;
  }
  return delta;
}

// Only transactions on the spent token's ancestry can authenticate funding.
// Include settlement itself when the processor spends both inputs together.
export async function processorPath(p: Pool, settlement: Tx, source: Tx["inputs"][number]) {
  const path = [settlement];
  if (!await origin(p,source.address,source,path)) throw Error("Surf Lending: unverified processor path");
  return path;
}
