import { PromisePool } from "@supercharge/promise-pool";
import { CHAIN } from "../../helpers/chains";
import {
  CometBftTx,
  CosmosChainMetricConfig,
  getBlockRangeForTimestamps,
  getWindowTxs,
  makeBlockWindows,
} from "../../helpers/cosmosChainFees";
import { getReceiptMetrics } from "../../helpers/evmChainFees";
import { postURL } from "../../utils/fetchURL";

export const MANTRA_START = "2026-11-28";
const COVERAGE_START = Date.parse(MANTRA_START) / 1_000;

const ARCHIVE = "https://rpc.archive.mantrachain.io";
const INDEXER = "https://mantra-rpc.polkachu.com";
const EVM_ARCHIVE = "https://evm.archive.mantrachain.io";

const cosmosConfig: CosmosChainMetricConfig = { chain: CHAIN.MANTRA, rpcs: [ARCHIVE], denoms: {} };
const indexConfig: CosmosChainMetricConfig = { ...cosmosConfig, rpcs: [INDEXER] };

const BLOCKS_PER_QUERY = 1_000;
const ARCHIVE_SAMPLE_SIZE = 20;
const RECEIPTS_PER_REQUEST = 25;
const RPC_TIMEOUT = 15_000;

type EthereumTransaction = { hash: string; height: number };
type ArchiveBlock = { header: { height: string }; num_txs: string | number };

function attributes(tx: CometBftTx, type: string, key: string) {
  return (tx.tx_result?.events ?? []).filter(event => event.type === type)
    .flatMap(event => event.attributes ?? [])
    .filter(attribute => attribute.key === key)
    .map(attribute => attribute.value ?? "");
}

// cosmos transactions list "address/sequence" per signer, evm ones name the sender on their message event
function getSigners(tx: CometBftTx) {
  const cosmosSigners = attributes(tx, "tx", "acc_seq").map(accSeq => accSeq.split("/")[0]);
  const evmSenders = (tx.tx_result?.events ?? [])
    .map(event => event.attributes ?? [])
    .filter(attrs => attrs.some(({ key, value }) => key === "action" && value?.endsWith(".MsgEthereumTx")))
    .flatMap(attrs => attrs.filter(({ key }) => key === "sender").map(({ value }) => value ?? ""));
  return [...cosmosSigners, ...evmSenders].filter(Boolean);
}

function nativeAmount(coins: string): bigint {
  if (!coins) return 0n;
  const match = /^(\d+)amantra$/.exec(coins);
  if (!match) throw new Error(`mantra: unexpected native fee ${coins}`);
  return BigInt(match[1]);
}

function classifyTransactions(transactions: CometBftTx[]) {
  const cosmosHashes = new Set<string>();
  const evm = new Map<string, EthereumTransaction>();
  const users = new Set<string>();
  let nativeFees = 0n;
  let nativeCount = 0;
  for (const tx of transactions) {
    if (!tx.hash || !tx.tx_result || !Number.isSafeInteger(Number(tx.height)) || Number(tx.height) < 1)
      throw new Error("mantra: malformed cosmos transaction");
    const txHash = tx.hash.toLowerCase();
    if (cosmosHashes.has(txHash)) throw new Error(`mantra: duplicate cosmos transaction ${txHash}`);
    cosmosHashes.add(txHash);
    getSigners(tx).forEach(signer => users.add(signer));

    const hashes = new Set(attributes(tx, "ethereum_tx", "ethereumTxHash").map(hash => hash.toLowerCase()));
    if (hashes.size) {
      // the cosmos fee event is prepaid gas. the receipt already accounts for the refund.
      for (const hash of hashes) {
        if (!/^0x[0-9a-f]{64}$/.test(hash) || evm.has(hash))
          throw new Error(`mantra: invalid or repeated evm hash ${hash}`);
        evm.set(hash, { hash, height: Number(tx.height) });
      }
      continue;
    }
    if (attributes(tx, "message", "action").some(action => action.endsWith(".MsgEthereumTx")))
      throw new Error(`mantra: evm transaction missing its hash ${txHash}`);

    const events = tx.tx_result.events ?? [];
    if (Number(tx.tx_result.code ?? 0) !== 0 && Number(tx.tx_result.gas_wanted ?? 0) === 0 && !events.length)
      continue;
    const fees = attributes(tx, "tx", "fee");
    if (fees.length > 1) throw new Error(`mantra: multiple native fee events for ${txHash}`);
    nativeFees += nativeAmount(fees[0] ?? "");
    nativeCount++;
  }

  return { nativeFees, nativeCount, users, evmTransactions: [...evm.values()] };
}

function verifyArchiveSample(from: number, to: number, blocks: ArchiveBlock[], txs: CometBftTx[]) {
  const byHeight = new Map<number, number>();
  for (const tx of txs) {
    const height = Number(tx.height);
    byHeight.set(height, (byHeight.get(height) ?? 0) + 1);
  }

  const seen = new Set<number>();
  for (const block of blocks) {
    const height = Number(block.header.height);
    if (!Number.isSafeInteger(height) || height < from || height > to || seen.has(height))
      throw new Error(`mantra: invalid archive sample for blocks ${from}-${to}`);
    seen.add(height);
    const count = Number(block.num_txs);
    if (!Number.isSafeInteger(count) || count < 0 || count !== (byHeight.get(height) ?? 0))
      throw new Error(`mantra: transaction index disagrees with archive at block ${height}`);
  }
  if (seen.size !== to - from + 1) throw new Error(`mantra: incomplete archive sample for blocks ${from}-${to}`);
}

async function archiveRpc(method: string, params: Record<string, string>) {
  const { result, error } = await postURL(ARCHIVE, { jsonrpc: "2.0", id: 1, method, params }, 1, { timeout: RPC_TIMEOUT });
  if (error || !result) throw new Error(`mantra: archive ${method} failed: ${JSON.stringify(error)}`);
  return result;
}

function verifyWindowTime(end: number, blockTime: string) {
  const timestamp = Date.parse(blockTime);
  if (!Number.isFinite(timestamp) || timestamp < end * 1000)
    throw new Error("mantra: archive has not reached the end of the window");
}

type Receipt = { transactionHash: string; blockNumber: string; gasUsed: string; effectiveGasPrice: string };
type ReceiptResponse = { id: number; result?: Receipt; error?: unknown };

function matchReceipts(transactions: EthereumTransaction[], response: ReceiptResponse[]) {
  if (!Array.isArray(response) || response.length !== transactions.length)
    throw new Error("mantra: incomplete receipt batch");

  const byId = new Map(response.map(item => [item.id, item]));
  return transactions.map(({ hash, height }, id) => {
    const item = byId.get(id);
    const receipt = item?.result;
    if (item?.error || !receipt || receipt.transactionHash?.toLowerCase() !== hash
      || Number(receipt.blockNumber) !== height
      || !/^0x[0-9a-f]+$/i.test(receipt.gasUsed)
      || !/^0x[0-9a-f]+$/i.test(receipt.effectiveGasPrice))
      throw new Error(`mantra: missing or invalid receipt for ${hash} at block ${height}`);
    return receipt;
  });
}

export async function fetchMantraTransactions(start: number, end: number) {
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start)
    throw new Error("mantra: expected a valid start and end timestamp");
  if (start < COVERAGE_START)
    throw new Error(`mantra: window begins before coverage starts on ${MANTRA_START}`);

  const range = await getBlockRangeForTimestamps(cosmosConfig, start, end, { allowEmpty: true });
  const after = await archiveRpc("block", { height: String(range.toBlock + 1) });
  verifyWindowTime(end, after.block.header.time);
  if (range.toBlock < range.fromBlock) return classifyTransactions([]);

  const { results, errors } = await PromisePool.withConcurrency(3).for(
    makeBlockWindows(range.fromBlock, range.toBlock, BLOCKS_PER_QUERY),
  ).process(async window => {
    const txs = await getWindowTxs(indexConfig, window);
    if (txs.some(tx => Number(tx.height) < window.fromBlock || Number(tx.height) > window.toBlock))
      throw new Error("mantra: transaction outside the requested block window");

    // a node can retain blocks after losing their tx index, so compare with archive block metadata.
    const endSample = Math.min(window.toBlock, window.fromBlock + ARCHIVE_SAMPLE_SIZE - 1);
    const sample = await archiveRpc("blockchain", {
      minHeight: String(window.fromBlock), maxHeight: String(endSample),
    });
    verifyArchiveSample(window.fromBlock, endSample, sample.block_metas, txs);
    return txs;
  });
  if (errors.length) throw errors[0];

  return classifyTransactions(results.flat());
}

export async function fetchMantraFees(start: number, end: number) {
  const { nativeFees, evmTransactions } = await fetchMantraTransactions(start, end);
  const chunks = Array.from({ length: Math.ceil(evmTransactions.length / RECEIPTS_PER_REQUEST) }, (_, i) =>
    evmTransactions.slice(i * RECEIPTS_PER_REQUEST, (i + 1) * RECEIPTS_PER_REQUEST),
  );
  const receipts = await PromisePool.withConcurrency(2).for(chunks).process(async chunk => {
    const response = await postURL(EVM_ARCHIVE, chunk.map(({ hash }, id) => ({
      jsonrpc: "2.0", id, method: "eth_getTransactionReceipt", params: [hash],
    })), 1, { timeout: RPC_TIMEOUT });
    return matchReceipts(chunk, response);
  });
  if (receipts.errors.length) throw receipts.errors[0];

  return { nativeFees, evmFees: getReceiptMetrics(receipts.results.flat()).totalFeesWei };
}
