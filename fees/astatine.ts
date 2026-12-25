import { ChainApi, getProvider } from "@defillama/sdk";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { httpGet } from "../utils/fetchURL";
import { Interface } from "ethers";

// Nine Astatine miner contracts on Injective mainnet.
// Source: https://github.com/Jecta-ai/astatine-miner/blob/main/deployments/mainnet.toml
const MINERS = [
  "0xf92D6980087347032ED6a86AD557EC83bF76891d",
  "0xBAFeb47635ff1A9B92Fc3121CC993ae0ecb399f7",
  "0x9ef27bc7048D9b59B00057fdF8cDbD792Fa43e44",
  "0x7C827530eDE8fa5d0C38501ce1bAbE2B48Cfbd69",
  "0x596B7d46ea015fb70Dd1bc0125F2eb0A03cE9CF4",
  "0x3ef5b4a5588c9A955e8d8B32CbaD52668dcfD3DA",
  "0x0876fE93935efF7F37bF425DC326da8c06e065dA",
  "0x64A8b8a513635a7F09AF797B76c25AA099c8F5ee",
  "0xb48bc5f57B352f008baE6044B1A9116C10647536",
];

// Multicall3 canonical deployment (https://www.multicall3.com/deployments).
const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11";
const TRY_AGGREGATE_ABI =
  "function tryAggregate(bool requireSuccess, tuple(address target, bytes callData)[] calls) payable returns (tuple(bool success, bytes returnData)[] returnData)";
const TOTAL_FEES_COLLECTED_ABI = "function totalFeesCollected() view returns (uint256)";
const GET_BLOCK_NUMBER_ABI = "function getBlockNumber() view returns (uint256)";
const MULTICALL_INTERFACE = new Interface([TRY_AGGREGATE_ABI, GET_BLOCK_NUMBER_ABI]);
const MINER_INTERFACE = new Interface([TOTAL_FEES_COLLECTED_ABI]);
const TOTAL_FEES_CALLDATA = MINER_INTERFACE.encodeFunctionData("totalFeesCollected");
const BLOCK_NUMBER_CALLDATA = MULTICALL_INTERFACE.encodeFunctionData("getBlockNumber");

const BLOCK_HINT_BASE = `https://coins.llama.fi/block/${CHAIN.INJECTIVE}`;
const HINT_TIMEOUT_MS = 10_000;
const CACHE_TTL_MS = 60_000;
const MAX_CACHE_ENTRIES = 1024;
const MAX_SEARCH_STEPS = 32;
const MAX_STATE_BLOCK_ATTEMPTS = 3;
const MAX_UINT256 = (1n << 256n) - 1n;
const UINT256_WORD_RE = /^0x[0-9a-fA-F]{64}$/;
// Astatine mainnet deployment begins at block 195421043 (public manifest:
// https://github.com/Jecta-ai/astatine-miner/blob/main/deployments/mainnet.toml).
// Block 196000000 is a conservative deployment-era RPC lower bound that predates the adapter start
// (2026-12-16T00:00:00Z) and is available from the keyless Injective RPC. Only its live header is
// used to estimate a fallback candidate; canonical header verification still decides the boundary.
const FALLBACK_LOWER_BOUND_BLOCK = 196_000_000;

const FEE_LABEL = "Submission Fees";
const REVENUE_LABEL = "Submission Fees To Protocol";
const PROTOCOL_REVENUE_LABEL = "Submission Fees Retained By Protocol";

type Header = { number: number; timestamp: number };
class BlockNotFoundError extends Error {}
class StateBlockMismatchError extends Error {}
type CacheEntry<T> = { promise: Promise<T>; expiresAt: number };

let provider: ReturnType<typeof getProvider> | undefined;
function injectiveProvider(): ReturnType<typeof getProvider> {
  if (!provider) {
    const loaded = getProvider(CHAIN.INJECTIVE);
    if (!loaded) throw new Error("Astatine: Injective RPC provider is unavailable");
    provider = loaded;
  }
  return provider;
}

const headerCache = new Map<number, CacheEntry<Header>>();
const boundaryCache = new Map<number, CacheEntry<number>>();

// Bounded, short-lived cache that also deduplicates concurrent lookups. Rejected promises are
// evicted immediately so transient failures can be retried; TTL limits stale near-head data.
function cached<T>(cache: Map<number, CacheEntry<T>>, key: number, load: () => Promise<T>): Promise<T> {
  const now = Date.now();
  const existing = cache.get(key);
  if (existing && existing.expiresAt > now) return existing.promise;
  if (existing) cache.delete(key);

  const promise = load();
  cache.set(key, { promise, expiresAt: now + CACHE_TTL_MS });
  promise.catch(() => {
    const current = cache.get(key);
    if (current?.promise === promise) cache.delete(key);
  });
  while (cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  return promise;
}

function parseHeader(block: unknown, context: string): Header {
  if (typeof block !== "object" || block === null) {
    throw new Error(`Astatine: block header ${context} not found`);
  }
  const raw = block as { number?: unknown; timestamp?: unknown };
  const { number, timestamp } = raw;
  if (typeof number !== "number" || !Number.isSafeInteger(number) || number < 0 || Object.is(number, -0)) {
    throw new Error(`Astatine: invalid header number for ${context}`);
  }
  if (typeof timestamp !== "number" || !Number.isSafeInteger(timestamp) || timestamp < 0 || Object.is(timestamp, -0)) {
    throw new Error(`Astatine: invalid header timestamp for ${context}`);
  }
  return { number, timestamp };
}

function errorText(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

async function getHeader(blockNumber: number): Promise<Header> {
  if (!Number.isInteger(blockNumber) || blockNumber < 0) throw new Error(`Astatine: invalid block number ${blockNumber}`);
  return cached(headerCache, blockNumber, async () => {
    let block: unknown;
    try {
      block = await injectiveProvider().getBlock(blockNumber);
    } catch (error) {
      // ethers/LlamaProvider throws for heights above the current head ("block 0x... not found").
      // Normalize only that missing-block case; transport/parse errors must still propagate.
      if (/\bblock (?:0x[0-9a-f]+|\d+) not found\b/i.test(errorText(error))) {
        throw new BlockNotFoundError(`Astatine: block header ${blockNumber} not found`);
      }
      throw error;
    }
    if (!block) throw new BlockNotFoundError(`Astatine: block header ${blockNumber} not found`);
    const header = parseHeader(block, `block ${blockNumber}`);
    if (header.number !== blockNumber) {
      throw new Error(`Astatine: invalid header for block ${blockNumber}`);
    }
    return header;
  });
}

async function getLatestHeader(): Promise<Header> {
  const block = await injectiveProvider().getBlock("latest");
  if (!block) throw new Error("Astatine: latest block header not found");
  return parseHeader(block, "latest block header");
}

async function getBlockHint(timestamp: number): Promise<number> {
  const payload: unknown = await httpGet(`${BLOCK_HINT_BASE}/${timestamp}`, { timeout: HINT_TIMEOUT_MS });
  if (typeof payload !== "object" || payload === null || !("height" in payload)) {
    throw new Error(`Astatine: invalid block hint for timestamp ${timestamp}`);
  }
  const raw = (payload as { height: unknown }).height;
  if (typeof raw !== "number" && typeof raw !== "string") {
    throw new Error(`Astatine: invalid block hint for timestamp ${timestamp}`);
  }
  if (typeof raw === "string" && !/^(0|[1-9][0-9]*)$/.test(raw)) {
    throw new Error(`Astatine: invalid block hint for timestamp ${timestamp}`);
  }
  const height = Number(raw);
  if (!Number.isSafeInteger(height) || height < 0) {
    throw new Error(`Astatine: invalid block hint for timestamp ${timestamp}`);
  }
  return height;
}

async function getFallbackBlockHint(target: number): Promise<number> {
  // coins.llama.fi is only a search hint. If it is unavailable, estimate a candidate from verified
  // Injective RPC headers; resolveBoundary below still brackets/binary-searches and verifies the
  // canonical boundary against adjacent headers (repeated/missing timestamp rules remain intact).
  const latest = await getLatestHeader();
  if (latest.timestamp < target) {
    throw new Error(`Astatine: timestamp ${target} is after chain head ${latest.number}`);
  }
  if (latest.number <= FALLBACK_LOWER_BOUND_BLOCK) {
    throw new Error(`Astatine: RPC block hint fallback unavailable at chain head ${latest.number}`);
  }
  const lower = await getHeader(FALLBACK_LOWER_BOUND_BLOCK);
  if (lower.timestamp >= target) {
    throw new Error(`Astatine: timestamp ${target} predates RPC block hint fallback lower bound`);
  }
  if (latest.timestamp <= lower.timestamp) {
    throw new Error(`Astatine: RPC block hint fallback requires monotonic head headers`);
  }
  const blocksPerSecond = (latest.number - lower.number) / (latest.timestamp - lower.timestamp);
  const estimated = latest.number - Math.round((latest.timestamp - target) * blocksPerSecond);
  if (!Number.isSafeInteger(estimated)) {
    throw new Error(`Astatine: invalid RPC block hint estimate for timestamp ${target}`);
  }
  return Math.min(latest.number, Math.max(lower.number + 1, estimated));
}

async function getHintCandidate(target: number): Promise<{ height: number; fallback: boolean }> {
  try {
    return { height: await getBlockHint(target), fallback: false };
  } catch {
    return { height: await getFallbackBlockHint(target), fallback: true };
  }
}

async function resolveBoundary(target: number): Promise<number> {
  // The block hint is untrusted: bracket with headers until ts(lo) < target <= ts(hi), then binary search.
  const candidate = await getHintCandidate(target);
  let hint = candidate.height;
  let hintHeader: Header;
  try {
    hintHeader = await getHeader(hint);
  } catch (error) {
    if (candidate.fallback || !(error instanceof BlockNotFoundError)) throw error;
    // A syntactic hint can still be beyond the RPC head; retry once with the RPC-derived
    // candidate. Malformed headers and provider errors still propagate unchanged.
    try {
      hint = await getFallbackBlockHint(target);
      hintHeader = await getHeader(hint);
    } catch (fallbackError) {
      if (fallbackError instanceof Error && /after chain head/.test(fallbackError.message)) throw fallbackError;
      throw error;
    }
  }
  let lo = -1;
  let hi = -1;

  if (hintHeader.timestamp >= target) {
    hi = hint;
    let step = 1;
    let bracketed = false;
    for (let i = 0; i < MAX_SEARCH_STEPS; i++) {
      const probe = hi - step;
      if (probe <= 0) {
        const genesisHeader = await getHeader(0);
        if (genesisHeader.timestamp >= target) return 0;
        lo = 0;
        bracketed = true;
        break;
      }
      const probeHeader = await getHeader(probe);
      if (probeHeader.timestamp < target) {
        lo = probe;
        bracketed = true;
        break;
      }
      hi = probe;
      step *= 2;
    }
    if (!bracketed) throw new Error(`Astatine: unable to bracket block for timestamp ${target}`);
  } else {
    lo = hint;
    let step = 1;
    const latest = await getLatestHeader();
    if (latest.timestamp < target) {
      throw new Error(`Astatine: timestamp ${target} is after chain head ${latest.number}`);
    }
    let bracketed = false;
    for (let i = 0; i < MAX_SEARCH_STEPS; i++) {
      const probe = Math.min(latest.number, lo + step);
      if (probe <= lo) throw new Error(`Astatine: unable to bracket block for timestamp ${target}`);
      const probeHeader = await getHeader(probe);
      if (probeHeader.timestamp >= target) {
        hi = probe;
        bracketed = true;
        break;
      }
      lo = probe;
      if (probe === latest.number) {
        throw new Error(`Astatine: timestamp ${target} is after chain head ${latest.number}`);
      }
      step *= 2;
    }
    if (!bracketed) throw new Error(`Astatine: unable to bracket block for timestamp ${target}`);
  }
  if (lo < 0 || hi < 0) throw new Error(`Astatine: unable to bracket block for timestamp ${target}`);

  for (let i = 0; hi - lo > 1; i++) {
    if (i >= MAX_SEARCH_STEPS) throw new Error(`Astatine: boundary search exceeded limit for timestamp ${target}`);
    const mid = lo + Math.floor((hi - lo) / 2);
    const midHeader = await getHeader(mid);
    if (midHeader.timestamp >= target) hi = mid;
    else lo = mid;
  }
  if (hi <= 0) throw new Error(`Astatine: invalid resolved block ${hi} for timestamp ${target}`);
  const hiHeader = await getHeader(hi);
  const prevHeader = await getHeader(hi - 1);
  if (hiHeader.timestamp < target || prevHeader.timestamp >= target) {
    throw new Error(`Astatine: boundary verification failed for timestamp ${target}`);
  }
  return hi;
}

async function firstBlockAtOrAfter(target: number): Promise<number> {
  if (!Number.isInteger(target) || target < 0) {
    throw new Error(`Astatine: invalid timestamp ${target}`);
  }
  return cached(boundaryCache, target, () => resolveBoundary(target));
}

export function parseUint256(value: unknown, context: string): bigint {
  if (typeof value === "bigint") {
    if (value < 0n || value > MAX_UINT256) {
      throw new Error(`Astatine: invalid uint256 for ${context}`);
    }
    return value;
  }
  if (typeof value === "string") {
    if (!/^(0|[1-9][0-9]*)$/.test(value)) {
      throw new Error(`Astatine: invalid uint256 for ${context}`);
    }
    let parsed: bigint;
    try {
      parsed = BigInt(value);
    } catch {
      throw new Error(`Astatine: invalid uint256 for ${context}`);
    }
    if (parsed > MAX_UINT256) throw new Error(`Astatine: uint256 out of range for ${context}`);
    return parsed;
  }
  throw new Error(`Astatine: invalid uint256 type for ${context}`);
}

function decodeUint256(returnData: unknown, context: string): bigint {
  if (typeof returnData !== "string" || !UINT256_WORD_RE.test(returnData)) {
    throw new Error(`Astatine: invalid ABI uint256 response for ${context}`);
  }
  return parseUint256(BigInt(returnData).toString(), context);
}

async function readMinersTotalsOnce(block: number): Promise<bigint[]> {
  if (!Number.isInteger(block) || block < 0) throw new Error(`Astatine: invalid state block ${block}`);
  // Direct Multicall3 tryAggregate via ChainApi.call lets one eth_call carry both the nine miner
  // counters and Multicall3.getBlockNumber(), checking that the same historical execution ran at
  // the requested block (ChainApi.multiCall encodes a single ABI per batch, so it cannot mix them).
  const api = new ChainApi({ chain: CHAIN.INJECTIVE, block });
  const calls: [string, string][] = [
    ...MINERS.map((miner): [string, string] => [miner, TOTAL_FEES_CALLDATA]),
    [MULTICALL3, BLOCK_NUMBER_CALLDATA],
  ];
  const results: unknown = await api.call({
    target: MULTICALL3,
    abi: TRY_AGGREGATE_ABI,
    // SDK CallParams typing omits nested tuple arrays that ethers ABI encoding accepts.
    params: [false, calls] as unknown as string[],
  });
  if (!Array.isArray(results) || results.length !== MINERS.length + 1) {
    throw new Error(`Astatine: expected ${MINERS.length} miner results and one block-number check at block ${block}`);
  }

  const totals: bigint[] = [];
  for (let i = 0; i < MINERS.length; i++) {
    const entry = results[i];
    if (!Array.isArray(entry) || entry.length !== 2 || entry[0] !== true) {
      throw new Error(`Astatine: totalFeesCollected failed for miner ${i + 1} at block ${block}`);
    }
    totals.push(decodeUint256(entry[1], `miner ${i + 1} at block ${block}`));
  }

  const guardEntry = results[MINERS.length];
  if (!Array.isArray(guardEntry) || guardEntry.length !== 2 || guardEntry[0] !== true) {
    throw new Error(`Astatine: Multicall3 block-number validation failed at block ${block}`);
  }
  const executedAt = decodeUint256(guardEntry[1], `Multicall3 block number at block ${block}`);
  if (executedAt !== BigInt(block)) {
    throw new StateBlockMismatchError(`Astatine: historical read executed at block ${executedAt}, requested block ${block}`);
  }
  return totals;
}

async function readMinersTotals(block: number): Promise<bigint[]> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await readMinersTotalsOnce(block);
    } catch (error) {
      // Injective load-balanced RPC backends can intermittently return the latest block context for
      // a historical call; retry a bounded number of times, then fail closed on persistent mismatch.
      if (attempt >= MAX_STATE_BLOCK_ATTEMPTS || !(error instanceof StateBlockMismatchError)) throw error;
    }
  }
}

async function fetch(options: FetchOptions) {
  if (!Number.isInteger(options.startTimestamp) || !Number.isInteger(options.endTimestamp) || options.endTimestamp <= options.startTimestamp) {
    throw new Error(`Astatine: invalid interval [${options.startTimestamp}, ${options.endTimestamp})`);
  }
  const startBlock = await firstBlockAtOrAfter(options.startTimestamp);
  const endBoundaryBlock = await firstBlockAtOrAfter(options.endTimestamp);
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  if (startBlock === endBoundaryBlock) {
    // Both independently verified boundaries resolve to the same block, proving there is no block
    // with timestamp in [startTimestamp, endTimestamp). No miner-state reads are needed.
    dailyFees.addGasToken(0n, FEE_LABEL);
    dailyRevenue.addGasToken(0n, REVENUE_LABEL);
    dailyProtocolRevenue.addGasToken(0n, PROTOCOL_REVENUE_LABEL);
    return { dailyFees, dailyRevenue, dailyProtocolRevenue };
  }
  const endBlock = endBoundaryBlock - 1;
  const baselineBlock = startBlock - 1;
  if (baselineBlock < 0 || endBlock < startBlock) {
    throw new Error(`Astatine: invalid block range [${startBlock}, ${endBlock}]`);
  }

  const before = await readMinersTotals(baselineBlock);
  const after = await readMinersTotals(endBlock);
  let feeDelta = 0n;
  for (let i = 0; i < MINERS.length; i++) {
    if (after[i] < before[i]) {
      throw new Error(`Astatine: totalFeesCollected decreased for miner ${i + 1} between blocks ${baselineBlock} and ${endBlock}`);
    }
    feeDelta += after[i] - before[i];
  }

  dailyFees.addGasToken(feeDelta, FEE_LABEL);
  dailyRevenue.addGasToken(feeDelta, REVENUE_LABEL);
  dailyProtocolRevenue.addGasToken(feeDelta, PROTOCOL_REVENUE_LABEL);
  return { dailyFees, dailyRevenue, dailyProtocolRevenue };
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  chains: [CHAIN.INJECTIVE],
  start: "2026-12-16",
  fetch,
  methodology: {
    Fees:
      "Native INJ fees paid by miners submitting computational proofs across nine Astatine mining contracts. Includes paid submissions rejected as invalid or not better. Excludes reverted transactions and network gas fees.",
    Revenue:
      "All mining submission fees accrued by Astatine. Mining rewards are distributed separately from prefunded AST reserves.",
    ProtocolRevenue:
      "Submission fees accrued by Astatine are currently retained by the protocol in the nine miner contracts; no fee split to stakers, treasury payouts, or buybacks is active yet.",
  },
  breakdownMethodology: {
    Fees: {
      [FEE_LABEL]:
        "Native INJ fees paid by miners submitting computational proofs across nine Astatine mining contracts, including paid submissions rejected as invalid or not better; excludes reverted transactions and network gas fees.",
    },
    Revenue: {
      [REVENUE_LABEL]:
        "All mining submission fees accrued by Astatine; mining rewards are distributed separately from prefunded AST reserves.",
    },
    ProtocolRevenue: {
      [PROTOCOL_REVENUE_LABEL]:
        "Submission fees accrued by Astatine are currently retained by the protocol in the nine miner contracts; no fee split to stakers, treasury payouts, or buybacks is active yet.",
    },
  },
};

export default adapter;
