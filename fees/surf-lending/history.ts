import * as sdk from "@defillama/sdk";

const cardano = sdk.chains.cardano;
type Tx = Awaited<ReturnType<typeof cardano.getTxUtxos>>;

// Refill jobs reuse the same historical transactions for many UTC windows.
// Only immutable, content-addressed fields. Never cache a tip, unspent set,
// consumed_by_tx, or a failure. Bound memory and keep endpoint views separate.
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
  if (archive.size >= 4096) archive.delete(archive.keys().next().value!);
  archive.set(id, fetch);
  fetch.catch(() => { if (archive.get(id) === fetch) archive.delete(id); });
  return fetch;
}
