import * as sdk from "@defillama/sdk";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";
import { sleep } from "../utils/utils";

const { substrate, rpc } = sdk.chains;

// sdk default RPC is pruned
const ARCHIVE_RPC = "https://archive.chain.opentensor.ai";
const RAO_PER_TAO = 1e9;
const SLOT_SEC = 12; // Aura slot

// root (0) has no pool, Chutes (64) is excluded as in the TVL adapter
const EXCLUDED_NETUIDS = new Set([0, 64]);

// authors get swap fees since spec 380, these keys (from 2026-08-17 22:35 UTC) never sign, so their balance growth is the fee
const FEES_START_TS = Date.UTC(2026, 7, 18) / 1000;
// PoA authors run by the Rao Foundation
const AUTHOR_FEES_METRIC: "Revenue" | "SupplySideRevenue" = "Revenue";

const SUBNET_VOLUME = substrate.storagePrefix("SubtensorModule", "SubnetVolume");
const NETWORK_REGISTERED_AT = substrate.storagePrefix("SubtensorModule", "NetworkRegisteredAt");
const NO_POOL_NETUID = 0;
const DEFAULT_FEE_RATE = 33n; // Swap.DefaultFeeRate
const FEE_RATE_SCALE = 65_535n;
const FEE_BOUND_SLACK_PERCENT = 1n;
const AURA_AUTHORITIES = substrate.hex(substrate.storagePrefix("Aura", "Authorities"));

// archive limits: about 60 requests a minute, 50 calls per batch, a small budget for old-state reads (-32004)
const MIN_GAP_MS = 1_050;
const RATE_LIMIT_WAIT_MS = 61_000;
const HISTORY_BUDGET_WAIT_MS = 30_000;
const HISTORY_BUDGET_ERROR_CODE = -32004;
const REQUEST_RETRIES = 20;
const REQUEST_TIMEOUT_MS = 60_000;
const BATCH_SIZE_MAX = 50;
const KEYS_PAGE_SIZE = 1_000;
const KEYS_PAGE_COUNT_MAX = 4; // the subnet limit is 128
const BLOCK_SEARCH_PROBES_MAX = 64;
const SLOT_ESTIMATE_PROBES_MAX = 8; // then bisect, for long chain halts
const CACHE_SIZE_MAX = 256;
const HEAD_CACHE_MS = 30_000;

const LABEL_SWAP_FEES = METRIC.SWAP_FEES;
const LABEL_FEES_TO_AUTHORS = "Swap Fees To Block Authors";

type Call = { method: string; params: any[] };

const waitFor = (e: unknown): number | undefined => {
  if (e instanceof rpc.JsonRpcError && e.code === HISTORY_BUDGET_ERROR_CODE) return HISTORY_BUDGET_WAIT_MS;
  if (rpc.isRateLimitError(e)) return RATE_LIMIT_WAIT_MS;
};

// serialized across the windows the runner runs in parallel
let queue: Promise<unknown> = Promise.resolve();
let lastRequestMs = 0;
function request(calls: Call[]): Promise<any[]> {
  if (calls.length === 0 || calls.length > BATCH_SIZE_MAX) throw new Error(`bittensor-dtao: batch of ${calls.length} calls`);
  const run = queue.then(async () => {
    for (let attempt = 0; ; attempt++) {
      await sleep(Math.max(0, lastRequestMs + MIN_GAP_MS - Date.now()));
      lastRequestMs = Date.now();
      try {
        return await rpc.jsonRpcBatch(calls, { endpoints: [ARCHIVE_RPC], retries: 2, timeout: REQUEST_TIMEOUT_MS });
      } catch (e) {
        const waitMs = waitFor(e);
        if (waitMs === undefined || attempt >= REQUEST_RETRIES) throw e;
        await sleep(waitMs);
      }
    }
  });
  queue = run.catch(() => undefined); // the caller gets the error
  return run;
}

function remember<K, V>(cache: Map<K, V>, key: K, value: V): V {
  if (cache.size >= CACHE_SIZE_MAX) cache.delete(cache.keys().next().value as K);
  cache.set(key, value);
  return value;
}

type Block = { number: number; hash: string; timestamp: number };

// Aura pre-runtime digest: 6 ++ "aura" ++ Vec<u8> holding the u64 slot
function auraSlotTimestamp(header: any): number {
  for (const log of header.digest.logs as string[]) {
    const bytes = substrate.toBuf(log);
    if (bytes[0] !== 6 || bytes.subarray(1, 5).toString() !== "aura") continue;
    const length = substrate.decodeCompact(bytes, 5);
    if (Number(length.value) !== 8) throw new Error(`bittensor-dtao: aura digest of ${length.value} bytes`);
    return Number(substrate.decodeUint(bytes, { offset: 5 + length.length, bytes: 8 })) * SLOT_SEC;
  }
  throw new Error(`bittensor-dtao: no aura slot in header ${header.number}`);
}

// headers are outside the old-state budget
async function getBlocks(numbers: number[]): Promise<Block[]> {
  const hashes: (string | null)[] = await request(numbers.map((n) => ({ method: "chain_getBlockHash", params: [n] })));
  hashes.forEach((hash, i) => { if (!hash) throw new Error(`bittensor-dtao: no block ${numbers[i]}`); });
  const headers = await request(hashes.map((hash) => ({ method: "chain_getHeader", params: [hash] })));
  return headers.map((header, i) => {
    if (parseInt(header.number, 16) !== numbers[i]) throw new Error(`bittensor-dtao: header ${header.number} for block ${numbers[i]}`);
    return { number: numbers[i], hash: hashes[i]!, timestamp: auraSlotTimestamp(header) };
  });
}

let headCache: { block: Promise<Block>; readAtMs: number } | undefined;
function getFinalizedBlock(): Promise<Block> {
  if (headCache && Date.now() - headCache.readAtMs < HEAD_CACHE_MS) return headCache.block;
  const block = (async () => {
    const [hash] = await request([{ method: "chain_getFinalizedHead", params: [] }]);
    const [header] = await request([{ method: "chain_getHeader", params: [hash] }]);
    return { number: parseInt(header.number, 16), hash, timestamp: auraSlotTimestamp(header) };
  })();
  block.catch(() => { headCache = undefined; });
  headCache = { block, readAtMs: Date.now() };
  return block;
}

// last finalized block with timestamp <= ts, blocks are at least one slot apart so every probe bounds the answer
async function findBlockAtTimestamp(ts: number, hint?: Block): Promise<Block> {
  const head = await getFinalizedBlock();
  if (head.timestamp <= ts) throw new Error(`bittensor-dtao: finalized block ${head.number} at ${head.timestamp} is not past ${ts}`);
  let found = hint && hint.timestamp <= ts ? hint : undefined;
  let low = found ? found.number : head.number - Math.ceil((head.timestamp - ts) / SLOT_SEC);
  let high = head.number;
  for (let probe = 0; probe < BLOCK_SEARCH_PROBES_MAX; probe++) {
    if (found) high = Math.min(high, found.number + Math.floor((ts - found.timestamp) / SLOT_SEC) + 1);
    if (found && found.number === low && high === low + 1) return found;
    let next = high - 1;
    if (found?.number !== low) next = low;
    else if (probe >= SLOT_ESTIMATE_PROBES_MAX) next = low + Math.floor((high - low) / 2);
    const [block] = await getBlocks([next]);
    if (block.timestamp <= ts) {
      found = block;
      low = block.number;
    } else {
      high = block.number;
      low = Math.max(low, block.number - Math.ceil((block.timestamp - ts) / SLOT_SEC));
    }
  }
  throw new Error(`bittensor-dtao: block search for ${ts} did not converge`);
}

const blockAtTimestampCache = new Map<number, Promise<Block>>();
function blockAtTimestamp(ts: number, hint?: Block): Promise<Block> {
  const cached = blockAtTimestampCache.get(ts);
  if (cached) return cached;
  const lookup = findBlockAtTimestamp(ts, hint);
  lookup.catch(() => blockAtTimestampCache.delete(ts));
  return remember(blockAtTimestampCache, ts, lookup);
}

type Snapshot = {
  block: Block;
  volume: Map<number, bigint>; // rao, cumulative since registration
  registeredAt: Map<number, bigint>;
  feeRates: Map<number, bigint>; // read with the author balances only
  authorities: Map<string, { nonce: number; free: bigint }>;
};

const SUBNET_VOLUME_KEY_LENGTH = substrate.hex(SUBNET_VOLUME).length + 4; // Identity(u16 netuid)
function netuidOf(key: string): number {
  if (key.length !== SUBNET_VOLUME_KEY_LENGTH) throw new Error(`bittensor-dtao: unexpected SubnetVolume key ${key}`);
  return Buffer.from(key.slice(-4), "hex").readUInt16LE();
}
const netuidKey = (prefix: Buffer, netuid: number) => substrate.hex(Buffer.concat([prefix, substrate.encodeU16(netuid)]));

function decodeAuthorities(value: string | null): string[] {
  if (!value) throw new Error("bittensor-dtao: Aura.Authorities is empty");
  const reader = new substrate.ScaleReader(value);
  const count = Number(reader.compact());
  const pubkeys = Array.from({ length: count }, () => substrate.hex(reader.bytes(32)));
  if (reader.remaining !== 0) throw new Error("bittensor-dtao: unexpected Aura.Authorities layout");
  return pubkeys;
}

function storageValues(result: any, keys: string[], at: Block): Map<string, string | null> {
  if (!Array.isArray(result) || result.length !== 1) throw new Error(`bittensor-dtao: bad state_queryStorageAt reply at block ${at.number}`);
  const values = new Map<string, string | null>(result[0].changes);
  for (const key of keys) if (!values.has(key)) throw new Error(`bittensor-dtao: storage key ${key} missing at block ${at.number}`);
  return values;
}

async function getSnapshot(block: Block, withAuthors: boolean): Promise<Snapshot> {
  const volumeKeys: string[] = [];
  let authoritiesValue: string | null = null;
  for (let page = 0, startKey: string | null = null; ; page++) {
    if (page >= KEYS_PAGE_COUNT_MAX) throw new Error(`bittensor-dtao: more than ${KEYS_PAGE_COUNT_MAX * KEYS_PAGE_SIZE} subnets`);
    const [keys, authorities] = await request([
      { method: "state_getKeysPaged", params: [substrate.hex(SUBNET_VOLUME), KEYS_PAGE_SIZE, startKey, block.hash] },
      { method: "state_getStorage", params: [AURA_AUTHORITIES, block.hash] },
    ]);
    volumeKeys.push(...keys);
    authoritiesValue = authorities;
    if (keys.length < KEYS_PAGE_SIZE) break;
    startKey = keys[keys.length - 1];
  }
  const netuids = volumeKeys.map(netuidOf);
  const registeredKeys = netuids.map((netuid) => netuidKey(NETWORK_REGISTERED_AT, netuid));
  const pubkeys = withAuthors ? decodeAuthorities(authoritiesValue) : [];
  const accountKeys = pubkeys.map((key) => substrate.storageKey({ pallet: "System", item: "Account", key, hasher: "Blake2_128Concat" }));
  // SubnetVolume has no keys before the dTAO launch block (4920351)
  const feeRateKeys = withAuthors ? netuids.map((netuid) => substrate.storageKey({ pallet: "Swap", item: "FeeRate", key: substrate.encodeU16(netuid), hasher: "Twox64Concat" })) : [];
  const subnetKeys = [...volumeKeys, ...registeredKeys, ...feeRateKeys];
  const calls = [subnetKeys, accountKeys].filter((keys) => keys.length > 0).map((keys) => ({ method: "state_queryStorageAt", params: [keys, block.hash] }));
  const results = calls.length > 0 ? await request(calls) : [];
  const subnetResult = subnetKeys.length > 0 ? results[0] : [{ changes: [] }];
  const accountResult = results[results.length - 1];

  const subnetValues = storageValues(subnetResult, subnetKeys, block);
  const volume = new Map<number, bigint>();
  const registeredAt = new Map<number, bigint>();
  const feeRates = new Map<number, bigint>();
  netuids.forEach((netuid, i) => {
    const raw = subnetValues.get(volumeKeys[i]);
    if (!raw || raw.length !== 2 + 32) throw new Error(`bittensor-dtao: SubnetVolume(${netuid}) is not a u128 at block ${block.number}`);
    volume.set(netuid, substrate.decodeUint(raw, { bytes: 16 }));
    // ValueQuery: an unset entry reads as block 0
    registeredAt.set(netuid, substrate.decodeUint(subnetValues.get(registeredKeys[i]), { bytes: 8 }));
    if (withAuthors) {
      const feeRate = subnetValues.get(feeRateKeys[i]);
      feeRates.set(netuid, feeRate ? substrate.decodeUint(feeRate, { bytes: 2 }) : DEFAULT_FEE_RATE);
    }
  });

  const authorities = new Map<string, { nonce: number; free: bigint }>();
  if (withAuthors) {
    const accountValues = storageValues(accountResult, accountKeys, block);
    pubkeys.forEach((key, i) => {
      const info = substrate.decodeAccountInfo(accountValues.get(accountKeys[i]), { balanceBytes: 8 });
      authorities.set(key, { nonce: info.nonce, free: BigInt(info.free) });
    });
  }
  return { block, volume, registeredAt, feeRates, authorities };
}

// Consecutive windows share an edge block
const snapshotCache = new Map<string, Promise<Snapshot>>();
function snapshotAt(block: Block, withAuthors: boolean): Promise<Snapshot> {
  const key = `${block.hash}:${withAuthors}`;
  const cached = snapshotCache.get(key);
  if (cached) return cached;
  const snapshot = getSnapshot(block, withAuthors);
  snapshot.catch(() => snapshotCache.delete(key));
  return remember(snapshotCache, key, snapshot);
}

// registration resets SubnetVolume to 0 and dissolution removes it
function getVolumeDeltasRao(start: Snapshot, end: Snapshot): Map<number, bigint> {
  const deltas = new Map<number, bigint>();
  for (const [netuid, endVolume] of end.volume) {
    if (netuid === NO_POOL_NETUID) continue;
    const registeredAt = end.registeredAt.get(netuid)!;
    const registeredInside = registeredAt !== start.registeredAt.get(netuid) && registeredAt > BigInt(start.block.number) && registeredAt <= BigInt(end.block.number);
    const startVolume = start.volume.get(netuid);
    if (startVolume === undefined || registeredInside) {
      deltas.set(netuid, endVolume);
      continue;
    }
    if (endVolume < startVolume) throw new Error(`bittensor-dtao: SubnetVolume(${netuid}) fell without a registration in blocks ${start.block.number}..${end.block.number}`);
    deltas.set(netuid, endVolume - startVolume);
  }
  return deltas;
}

function getVolumeRao(deltas: Map<number, bigint>): bigint {
  let total = 0n;
  for (const [netuid, delta] of deltas) if (!EXCLUDED_NETUIDS.has(netuid)) total += delta;
  return total;
}

// the most the pools can pay authors: fee rate times the TAO side of every swap, fee-free protocol swaps included
function getFeeBoundRao(deltas: Map<number, bigint>, start: Snapshot, end: Snapshot): bigint {
  let total = 0n;
  for (const [netuid, delta] of deltas) {
    const endRate = end.feeRates.get(netuid);
    if (endRate === undefined) throw new Error(`bittensor-dtao: no fee rate for netuid ${netuid} at block ${end.block.number}`);
    const startRate = start.feeRates.get(netuid) ?? endRate;
    total += delta * (startRate > endRate ? startRate : endRate) / FEE_RATE_SCALE;
  }
  return total;
}

// these keys never sign, so a nonce change means an unknown outflow
function getAuthorFeesRao(start: Snapshot, end: Snapshot): bigint {
  const range = `blocks ${start.block.number}..${end.block.number}`;
  if (start.authorities.size !== end.authorities.size) throw new Error(`bittensor-dtao: authority set changed in ${range}`);
  let total = 0n;
  for (const [key, after] of end.authorities) {
    const before = start.authorities.get(key);
    if (!before) throw new Error(`bittensor-dtao: authority ${key} joined in ${range}`);
    if (before.nonce !== after.nonce) throw new Error(`bittensor-dtao: authority ${key} signed a transaction in ${range}`);
    if (after.free < before.free) throw new Error(`bittensor-dtao: authority ${key} balance fell in ${range}`);
    total += after.free - before.free;
  }
  return total;
}

const toTao = (rao: bigint) => Number(rao) / RAO_PER_TAO; // a window holds far less than 2^53 rao (9M TAO)

const fetch = async (options: FetchOptions) => {
  const withFees = options.fromTimestamp >= FEES_START_TS; // whole windows under the current authority set
  // (from - 1, to] so consecutive windows tile
  const startBlock = await blockAtTimestamp(options.fromTimestamp - 1);
  const endBlock = await blockAtTimestamp(options.toTimestamp, startBlock);
  const start = await snapshotAt(startBlock, withFees);
  const end = await snapshotAt(endBlock, withFees);

  const dailyVolume = options.createBalances();
  const deltas = getVolumeDeltasRao(start, end);
  dailyVolume.addCGToken("bittensor", toTao(getVolumeRao(deltas)));
  if (!withFees) return { dailyVolume };

  const feesRao = getAuthorFeesRao(start, end);
  // a credit that is not a swap fee pushes the author balances past what the swaps can pay
  const boundRao = getFeeBoundRao(deltas, start, end);
  if (feesRao * 100n > boundRao * (100n + FEE_BOUND_SLACK_PERCENT)) throw new Error(`bittensor-dtao: author balances grew ${feesRao} rao, above the ${boundRao} rao swap fee bound in blocks ${start.block.number}..${end.block.number}`);
  const feesTao = toTao(feesRao);
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  dailyFees.addCGToken("bittensor", feesTao, LABEL_SWAP_FEES);
  (AUTHOR_FEES_METRIC === "Revenue" ? dailyRevenue : dailySupplySideRevenue).addCGToken("bittensor", feesTao, LABEL_FEES_TO_AUTHORS);

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
    dailySupplySideRevenue,
  };
};

const AUTHOR_FEES_TEXT = "Swap fees received by the block authors, the Proof-of-Authority validators run by the Rao Foundation.";
const FEES_TEXT = "Swap fees (by default 33/65535 of the input, about 0.05%) paid on dTAO pool swaps, measured from 2026-08-18 as the TAO the block authors receive. Includes the Chutes (netuid 64) pool, whose fees reach the authors with the rest.";

const adapter: SimpleAdapter = {
  version: 2,
  // daily: each window needs an old-state snapshot, which the archive rations
  pullHourly: false,
  fetch,
  chains: [CHAIN.BITTENSOR],
  start: "2025-02-13",
  methodology: {
    Volume: "TAO bought and sold on every subnet dTAO pool (staking and unstaking swaps), from the chain's SubnetVolume counter. Excludes root (netuid 0, 1:1 staking without a pool) and Chutes (netuid 64). Includes the protocol's own emission swaps, which were a large share in the first weeks after the February 2025 launch.",
    Fees: FEES_TEXT,
    UserFees: "Swap fees paid by stakers and unstakers on dTAO pool swaps, from 2026-08-18.",
    Revenue: AUTHOR_FEES_METRIC === "Revenue" ? AUTHOR_FEES_TEXT : "None. Swap fees go to the block authors.",
    ProtocolRevenue: AUTHOR_FEES_METRIC === "Revenue" ? AUTHOR_FEES_TEXT : "None. Swap fees go to the block authors.",
    SupplySideRevenue: AUTHOR_FEES_METRIC === "Revenue" ? "None. The block authors are run by the protocol's foundation." : AUTHOR_FEES_TEXT,
  },
  breakdownMethodology: {
    Fees: { [LABEL_SWAP_FEES]: FEES_TEXT },
    UserFees: { [LABEL_SWAP_FEES]: FEES_TEXT },
    [AUTHOR_FEES_METRIC]: { [LABEL_FEES_TO_AUTHORS]: AUTHOR_FEES_TEXT },
    ...(AUTHOR_FEES_METRIC === "Revenue" ? { ProtocolRevenue: { [LABEL_FEES_TO_AUTHORS]: AUTHOR_FEES_TEXT } } : {}),
  },
};

export default adapter;
