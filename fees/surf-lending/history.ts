import PromisePool from "@supercharge/promise-pool";
import * as sdk from "@defillama/sdk";

const cardano = sdk.chains.cardano;
type Tx = Awaited<ReturnType<typeof cardano.getTxUtxos>>;

// Refill jobs reuse the same historical transactions for many UTC windows.
// Only immutable, content-addressed fields. Never cache a tip, unspent set,
// consumed_by_tx, or a failure. Bound memory and keep endpoint views separate.
// Keep recent backfill transactions reusable without retaining the entire chain.
const MAX_TRANSACTIONS = 4096;
export const YEAR_MS = 365n * 24n * 60n * 60n * 1000n;
export const BPS = 10000n;

// Bounded upstream concurrency while preserving canonical input order.
export async function orderedReads<T, R>(rows: T[], read: (row: T) => Promise<R>) {
  const ordered = new Array<R>(rows.length);
  const { errors } = await PromisePool.withConcurrency(3).for(rows).process(async (row, i) => {
    ordered[i] = await read(row);
  });
  if (errors.length) throw errors[0];
  return ordered;
}

const archive = new Map<string, Promise<Tx>>();
export function historyTx(hash: string) {
  const id = cardano.getEndpoint() + "/" + hash;
  const prior = archive.get(id);
  if (prior) return prior;
  const fetch = cardano.getTxUtxos({ txHash: hash }).then(tx => {
    if (tx.hash !== hash || !Array.isArray(tx.inputs) || !Array.isArray(tx.outputs))
      throw Error("Surf Lending: inconsistent history");
    return { ...tx, outputs: tx.outputs.map(o => ({ ...o, consumed_by_tx: undefined })) };
  });
  if (archive.size >= MAX_TRANSACTIONS) archive.delete(archive.keys().next().value!);
  archive.set(id, fetch);
  fetch.catch(() => { if (archive.get(id) === fetch) archive.delete(id); });
  return fetch;
}
