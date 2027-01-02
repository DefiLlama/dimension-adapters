import * as sdk from "@defillama/sdk";
import { FetchOptions, ProtocolType, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

const { substrate } = sdk.chains;
// archive node: the sdk default (entrypoint-finney) prunes old state, and the sdk rotates env + default endpoints
const chain = "https://archive.chain.opentensor.ai";

// SubtensorModule.RAORecycledForRegistration (u16 netuid -> u64 rao) is a running total of the TAO miners and
// validators pay to register a UID on a subnet (burned_register); it may restart when the netuid is re-registered
// (NetworkRegisteredAt changes). Recycled TAO is taken out of TotalIssuance.
const RECYCLED_PREFIX = substrate.storagePrefix("SubtensorModule", "RAORecycledForRegistration");
const RAO_PER_TAO = 1e9;

// dTAO pool swap fees (FeeRate/65535 of the input) are paid to the block author (pallet swap, settle_*_fee_to_author).
// The Aura authorities are Proof-of-Authority keys run by the foundation; the current keys took over on
// 2026-08-17 22:35 UTC and never sign, so their free-balance growth is the fee.
const AUTHOR_FEES_START = Date.UTC(2026, 7, 18) / 1000;

const LABELS = {
  registration: "Registration Fees",
  registrationRecycled: "Registration Fees Recycled",
  swap: "Pool Swap Fees",
  swapToAuthors: "Pool Swap Fees To Block Authors",
};

const SLOT_SECONDS = 12; // Aura slot; blocks are at least one slot apart

const netuidOf = (key: string) => Buffer.from(key.slice(-4), "hex").readUInt16LE(); // Identity(u16)

// the archive allows ~60 HTTP requests a minute, so block lookups go in JSON-RPC batches
const batch = (calls: { method: string; params: any[] }[]) => sdk.chains.rpc.jsonRpcBatch(calls, { endpoints: [chain], retries: 5, chunkSize: 50 });

// time from the header's Aura pre-runtime digest (6 ++ "aura" ++ Vec<u8> of the u64 slot). Headers are not
// old-state reads, and the sdk's getBlockAtTimestamp assumes 6s blocks, which overshoots genesis on old dates.
function auraTime(header: any): number {
  for (const log of header.digest.logs as string[]) {
    const bytes = substrate.toBuf(log);
    if (bytes[0] !== 6 || bytes.subarray(1, 5).toString() !== "aura") continue;
    const length = substrate.decodeCompact(bytes, 5);
    return Number(substrate.decodeUint(bytes, { offset: 5 + length.length, bytes: 8 })) * SLOT_SECONDS;
  }
  throw new Error(`bittensor: no aura slot in header ${header.number}`);
}

async function blockTimes(numbers: number[]) {
  const [hashes] = await batch([{ method: "chain_getBlockHash", params: [numbers] }]);
  const headers = await batch(hashes.map((hash: string, i: number) => {
    if (!hash) throw new Error(`bittensor: no block ${numbers[i]}`);
    return { method: "chain_getHeader", params: [hash] };
  }));
  return headers.map((header: any, i: number) => ({ number: numbers[i], hash: hashes[i] as string, timestamp: auraTime(header) }));
}

// last block with time <= timestamp
async function blockAt(timestamp: number) {
  const [headHash] = await batch([{ method: "chain_getFinalizedHead", params: [] }]);
  const [headHeader] = await batch([{ method: "chain_getHeader", params: [headHash] }]);
  const head = { number: parseInt(headHeader.number, 16), timestamp: auraTime(headHeader) };
  if (head.timestamp <= timestamp) throw new Error(`bittensor: finalized head ${head.number} is not past ${timestamp}`);
  // blocks are >= one slot apart, so time(lo) <= timestamp < time(hi) holds from the first guess
  let [lo] = await blockTimes([Math.max(1, head.number - Math.ceil((head.timestamp - timestamp) / SLOT_SECONDS))]);
  if (lo.timestamp > timestamp) throw new Error(`bittensor: ${timestamp} predates block ${lo.number}`);
  let hi = Math.min(head.number, lo.number + Math.floor((timestamp - lo.timestamp) / SLOT_SECONDS) + 1);
  while (hi - lo.number > 1) {
    const step = Math.ceil((hi - lo.number) / 33);
    const probes = [];
    for (let n = lo.number + step; n < hi; n += step) probes.push(n);
    for (const block of await blockTimes(probes)) {
      if (block.timestamp <= timestamp) lo = block;
      else { hi = block.number; break; }
    }
  }
  return lo;
}

// the archive also rations old-state reads ("Historical work rate limit exceeded", -32004), wait and retry
async function snapshot(timestamp: number, withAuthors: boolean) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await readSnapshot(timestamp, withAuthors);
    } catch (e: any) {
      if (attempt >= 10 || !String(e?.message).includes("Historical work rate limit")) throw e;
      await sdk.chains.rpc.sleep(30_000);
    }
  }
}

async function readAuthors(at: string) {
  const raw = await substrate.getStorage({ chain, pallet: "Aura", item: "Authorities", at });
  if (!raw) throw new Error("bittensor: Aura.Authorities is empty");
  const reader = new substrate.ScaleReader(raw);
  const pubkeys = Array.from({ length: Number(reader.compact()) }, () => substrate.hex(reader.bytes(32)));
  if (reader.remaining !== 0) throw new Error("bittensor: unexpected Aura.Authorities layout");
  const accountKeys = pubkeys.map((key) => substrate.storageKey({ pallet: "System", item: "Account", key, hasher: "Blake2_128Concat" }));
  const accounts = await substrate.getStorageBatch({ chain, storageKeys: accountKeys, at });
  const authors = new Map<string, { nonce: number; free: bigint }>();
  pubkeys.forEach((key, i) => {
    const info = substrate.decodeAccountInfo(accounts[i], { balanceBytes: 8 });
    authors.set(key, { nonce: info.nonce, free: BigInt(info.free) });
  });
  return authors;
}

async function readSnapshot(timestamp: number, withAuthors: boolean) {
  const { hash: at, number } = await blockAt(timestamp);
  const authors = withAuthors ? await readAuthors(at) : undefined;
  const keys = await substrate.getAllKeys({ chain, prefix: RECYCLED_PREFIX, at });
  if (keys.length === 0) throw new Error(`bittensor: RAORecycledForRegistration is empty at block ${number}`);
  const netuids = keys.map(netuidOf);
  const registeredKeys = netuids.map((n) => substrate.storageKey({ pallet: "SubtensorModule", item: "NetworkRegisteredAt", key: substrate.encodeU16(n), hasher: "Identity" }));
  const [recycled, registeredAt] = await Promise.all([
    substrate.getStorageBatch({ chain, storageKeys: keys, at }),
    substrate.getStorageBatch({ chain, storageKeys: registeredKeys, at }),
  ]);
  const subnets = new Map<number, { recycled: bigint; registeredAt: bigint }>();
  netuids.forEach((n, i) => subnets.set(n, {
    recycled: substrate.decodeUint(recycled[i], { bytes: 8 }),
    registeredAt: substrate.decodeUint(registeredAt[i], { bytes: 8 }),
  }));
  return { number, subnets, authors };
}

type Snapshot = Awaited<ReturnType<typeof readSnapshot>>;

// the authority keys never sign, so a nonce change or a falling balance means an outflow we can't attribute
function getAuthorFeesRao(start: Snapshot, end: Snapshot): bigint {
  const range = `blocks ${start.number}..${end.number}`;
  if (start.authors!.size !== end.authors!.size) throw new Error(`bittensor: authority set changed in ${range}`);
  let total = 0n;
  for (const [key, after] of end.authors!) {
    const before = start.authors!.get(key);
    if (!before) throw new Error(`bittensor: authority ${key} joined in ${range}`);
    if (before.nonce !== after.nonce || after.free < before.free) throw new Error(`bittensor: authority ${key} spent funds in ${range}`);
    total += after.free - before.free;
  }
  return total;
}

function getRegistrationRao(start: Snapshot, end: Snapshot): bigint {
  let rao = 0n;
  for (const [netuid, after] of end.subnets) {
    const before = start.subnets.get(netuid);
    if (!before) { // netuid first registered inside the window
      rao += after.recycled;
      continue;
    }
    if (after.recycled >= before.recycled) { // re-registration does not always restart the counter (netuid 11 on 2024-05-09 kept it)
      rao += after.recycled - before.recycled;
      continue;
    }
    if (before.registeredAt === after.registeredAt) throw new Error(`bittensor: RAORecycledForRegistration(${netuid}) fell in blocks ${start.number}..${end.number}`);
    rao += after.recycled; // re-registered and the counter restarted
  }
  return rao;
}

const toTao = (rao: bigint) => Number(rao) / RAO_PER_TAO; // a day is far below 2^53 rao

const fetch = async (options: FetchOptions) => {
  const withAuthors = options.fromTimestamp >= AUTHOR_FEES_START; // whole windows under the current authority set
  // (from - 1, to] so consecutive windows share an edge block
  const start = await snapshot(options.fromTimestamp - 1, withAuthors);
  const end = await snapshot(options.toTimestamp, withAuthors);

  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();

  const registration = toTao(getRegistrationRao(start, end));
  dailyFees.addCGToken("bittensor", registration, LABELS.registration);
  dailyRevenue.addCGToken("bittensor", registration, LABELS.registrationRecycled);
  dailyHoldersRevenue.addCGToken("bittensor", registration, LABELS.registrationRecycled);
  if (!withAuthors) return { dailyFees, dailyRevenue, dailyHoldersRevenue }; // swap fee destination before 2026-08-18 is unverified

  const swap = toTao(getAuthorFeesRao(start, end));
  const dailyProtocolRevenue = options.createBalances();
  dailyFees.addCGToken("bittensor", swap, LABELS.swap);
  dailyRevenue.addCGToken("bittensor", swap, LABELS.swapToAuthors);
  dailyProtocolRevenue.addCGToken("bittensor", swap, LABELS.swapToAuthors);

  return { dailyFees, dailyRevenue, dailyHoldersRevenue, dailyProtocolRevenue };
};

const adapter: SimpleAdapter = {
  version: 2,
  // daily: every window reads two old-state snapshots, which the public archive node rate limits
  pullHourly: false,
  fetch,
  chains: [CHAIN.BITTENSOR],
  start: "2023-04-22", // the RAORecycledForRegistration counter shows no registrations through 2023-04-19, finney launched 2023-03-20
  protocolType: ProtocolType.CHAIN,
  methodology: {
    Fees: "TAO paid by miners and validators to register on a subnet, plus swap fees paid on dTAO subnet pools (from 2026-08-18). Excludes transaction fees, subnet registration costs and subnet buybacks.",
    Revenue: "Registration TAO recycled out of the circulating supply, plus dTAO pool swap fees received by the foundation-run block authors (from 2026-08-18).",
    HoldersRevenue: "TAO paid by miners and validators to register on a subnet, which the chain recycles out of the circulating supply.",
    ProtocolRevenue: "Swap fees on dTAO subnet pools received by the foundation-run block authors, from 2026-08-18.",
  },
  breakdownMethodology: {
    Fees: {
      [LABELS.registration]: "TAO paid by miners and validators to register a UID on a subnet.",
      [LABELS.swap]: "Swap fees (by default 33/65535 of the input, about 0.05%) paid on dTAO subnet pool swaps, from 2026-08-18.",
    },
    Revenue: {
      [LABELS.registrationRecycled]: "Registration TAO recycled out of the circulating supply.",
      [LABELS.swapToAuthors]: "dTAO pool swap fees received by the foundation-run block authors.",
    },
    HoldersRevenue: {
      [LABELS.registrationRecycled]: "Registration TAO recycled out of the circulating supply.",
    },
    ProtocolRevenue: {
      [LABELS.swapToAuthors]: "dTAO pool swap fees received by the foundation-run block authors.",
    },
  },
};

export default adapter;
