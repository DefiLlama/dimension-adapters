import { getProvider, log, indexer } from "@defillama/sdk";
import { TransactionReceipt, Transaction } from "ethers";
import { PromisePool } from '@supercharge/promise-pool'
import { FetchOptions } from "../adapters/types";

export async function getTxReceipts(chain: string, txHashes: string[]): Promise<(TransactionReceipt | null)[]> {
  txHashes = txHashes.map((tx) => tx.toLowerCase())
  const provider = getProvider(chain);
  const cache: any = {}

  const { results, errors } = await PromisePool
    .withConcurrency(20)
    .for(txHashes)
    .process(async txHash => provider.getTransactionReceipt(txHash))

  results.forEach((tx: any) => {
    if (tx) cache[tx.transactionHash.toLowerCase()] = tx
  })

  if (errors.length) {
    log(`Errors: ${errors.length} while fetching ${chain} txs...`)
    throw errors
  }
  const res = txHashes.map((hash) => cache[hash] || null)
  return res
}

export default getTxReceipts;


export async function getTransactions(chain: string, txHashes: string[]): Promise<(Transaction | null)[]> {
  txHashes = txHashes.map((tx) => tx.toLowerCase())
  const provider = getProvider(chain);
  const cache: any = {}



  const { results, errors } = await PromisePool
    .withConcurrency(20)
    .for(txHashes)
    .process(async txHash => provider.getTransaction(txHash))

  results.forEach((tx: any) => {
    if (tx) cache[tx.hash.toLowerCase()] = tx
  })

  if (errors.length) {
    log(`Errors: ${errors.length} while fetching ${chain} txs...`)
    throw errors
  }
  const res = txHashes.map((hash) => cache[hash] || null)
  res.filter(tx => tx).forEach((tx: any) => tx.data = tx.input)
  return res
}

// A provider a block or two behind answers getTransactionReceipt/getTransaction with null
// rather than an error, so callers that read null as "nothing happened" silently drop real
// data. Measured on a fixed set of five transactions: 0 to 2 nulls per run, varying between
// runs. These wrappers re-request only the stragglers and leave the result in hash order.
const RETRY_ATTEMPTS = 3;

async function retryByHash<T>(
  hashes: string[],
  fetchBatch: (batch: string[]) => Promise<(T | null)[]>,
): Promise<(T | null)[]> {
  const byHash = new Map<string, T>();
  let pending = hashes;

  for (let attempt = 0; attempt < RETRY_ATTEMPTS && pending.length; attempt++) {
    if (attempt) await new Promise((resolve) => setTimeout(resolve, 400 * attempt));

    const fetched = await fetchBatch(pending);
    pending.forEach((hash, index) => {
      const value = fetched[index];
      if (value) byHash.set(hash, value);
    });
    pending = pending.filter((hash) => !byHash.has(hash));
  }

  if (pending.length) log(`${pending.length} of ${hashes.length} hashes unresolved after ${RETRY_ATTEMPTS} attempts`);
  return hashes.map((hash) => byHash.get(hash) ?? null);
}

export function getTxReceiptsWithRetry(chain: string, txHashes: string[]) {
  return retryByHash(txHashes.map((hash) => hash.toLowerCase()), (batch) => getTxReceipts(chain, batch));
}

export function getTransactionsWithRetry(chain: string, txHashes: string[]) {
  return retryByHash(txHashes.map((hash) => hash.toLowerCase()), (batch) => getTransactions(chain, batch));
}

// tx hashes per indexer request, a longer list overflows the request URL (414)
const INDEXER_HASH_BATCH = 50;

// Transactions inside the fetch window: indexer first, RPC per hash when the chain isn't indexed or the indexer trails the window
export async function getWindowTransactions(options: FetchOptions, txHashes: string[]): Promise<any[]> {
  if (!txHashes.length) return [];
  if (indexer.isIndexerEnabled(options.chain)) {
    try {
      const [from_block, to_block] = await Promise.all([options.getFromBlock(), options.getToBlock()]);
      const batches: string[][] = [];
      for (let i = 0; i < txHashes.length; i += INDEXER_HASH_BATCH) {
        batches.push(txHashes.slice(i, i + INDEXER_HASH_BATCH));
      }
      const { results, errors } = await PromisePool
        .withConcurrency(8)
        .for(batches)
        .process(async (batch) => (await indexer.getTransactions({ chain: options.chain, transaction_hashes: batch, from_block, to_block })) ?? []);
      if (errors.length) throw errors[0];

      // Keyed by hash: the pool does not keep batch order and a repeated row must not count as two transactions.
      const byHash = new Map<string, any>();
      for (const tx of results.flat()) if (tx?.hash) byHash.set(String(tx.hash).toLowerCase(), tx);

      // Keep all hashes the indexer already returned and only fetch the missing ones over RPC.
      const missing = txHashes.filter((h) => !byHash.has(h.toLowerCase()));
      if (missing.length < txHashes.length) {
        if (missing.length) {
          console.error(`indexer returned ${byHash.size} of ${txHashes.length} ${options.chain} txs, fetching ${missing.length} missing via RPC`);
          const missingTxs = await getTransactionsWithRetry(options.chain, missing);
          missing.forEach((h, i) => byHash.set(h.toLowerCase(), missingTxs[i]));
        }
        // Hash order, with null where neither source has the transaction, so callers' missing-transaction checks still fire.
        return txHashes.map((h) => byHash.get(h.toLowerCase()) ?? null);
      }
      console.error(`indexer returned 0 of ${txHashes.length} ${options.chain} txs, falling back to RPC`);
    } catch (e) {
      console.error(`indexer failed on ${options.chain}, falling back to RPC`, (e as any)?.message);
    }
  }
  return getTransactionsWithRetry(options.chain, txHashes);
}
