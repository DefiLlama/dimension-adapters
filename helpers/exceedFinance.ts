import PromisePool from "@supercharge/promise-pool";
import * as sdk from "@defillama/sdk";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "./chains";
import { base58Decode, base58Encode, getAccounts, getProgramAccounts, getSignaturesForAddress, solanaRpc } from "./solana";

// Exceed note program
const PROGRAM = "par1tyqusak2f2DXg9RHv78SVHNWXkJLSbtJZQSuWjV";
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const PRECISION = 10n ** 12n;
const COMMITMENT = "finalized";
const SIGNATURE_PAGE_SIZE = 1000;
const MAX_SIGNATURE_PAGES = 10;
const TRANSACTION_CONCURRENCY = 5;
// refill bursts of getTransaction get rate limited
const TRANSACTION_RETRIES = 6;
const TRANSACTION_TIMEOUT_MS = 60_000;

const LABELS = {
  interest: "Note Interest",
  interestToHolders: "Note Interest To Holders",
  redemptionFees: "Redemption Fees",
  redemptionFeesToIssuer: "Redemption Fees To Exceed",
};

// how an instruction moves notes between holders and program accounts
type NoteFlow = "mint" | "tender" | "return" | "burn" | "internal" | "none";

// Anchor discriminators, sha256("global:<name>")[0..8]
const INSTRUCTIONS: Record<string, { name: string; flow: NoteFlow }> = {
  ceb0ca12c8d1b36c: { name: "stake", flow: "mint" },
  "2590c96589b6f12a": { name: "swap_lst", flow: "mint" },
  "9beae792ec9ea21e": { name: "migrate", flow: "mint" },
  "895fbb60fa8a1fb6": { name: "request_withdraw", flow: "tender" },
  "52b73f483328a7d4": { name: "cancel_withdrawal_request", flow: "return" },
  "28c826598a214d5b": { name: "restake_expired_withdraw", flow: "return" },
  ff5d0f8dbb5ef6a2: { name: "execute_withdraw", flow: "burn" },
  bd803da1b6da7735: { name: "close_withdrawal_window", flow: "internal" },
  "6a84939e3628da10": { name: "update_pair_yield", flow: "none" },
  e5c1c845c734bd57: { name: "update_pair_limits", flow: "none" },
  cfaa4e51558bdd99: { name: "create_withdrawal_window", flow: "none" },
  e78d0b8b20f2610d: { name: "fund_withdrawal_window", flow: "none" },
  "621cbb6257452e40": { name: "vault_withdraw", flow: "none" },
  dd50b02599bca044: { name: "create_token_metadata", flow: "none" },
  "732f9b3299c9f3b5": { name: "migrate_pair_v2", flow: "none" },
  "9cbe7e97a33ec0dc": { name: "create_pair", flow: "none" },
};
const ALLOWED_OPS: Record<NoteFlow, TokenOpKind[]> = {
  mint: ["mint"], tender: ["transfer"], return: ["transfer"], burn: ["burn"], internal: ["transfer"], none: [],
};
// sha256("event:ExecuteWithdrawEvent")[0..8], then u64 fee notes, burned notes, base paid
const EXECUTE_WITHDRAW_EVENT = "f205a8fb1242c441";

type TokenOpKind = "mint" | "burn" | "transfer";
type TokenOp = { kind: TokenOpKind; mint: string; amount: bigint };
type Checkpoint = { intervalRate: bigint; secondsPerInterval: bigint; lastRate: bigint; lastTimestamp: bigint };
type Pair = Checkpoint & { baseMint: string; baseDecimals: number; noteMint: string; noteDecimals: number };
type RateLog = { elapsed: bigint; intervalRate: bigint; totalRate: bigint; rate: bigint };
type Frame = { data: Buffer; accounts: string[]; tokenOps: TokenOp[]; rateLogs: RateLog[]; events: Buffer[] };
type Update = { kind: "yield"; log: RateLog } | { kind: "create" };
type Effect = {
  signature: string;
  slot: number;
  timestamp: bigint;
  holderDelta: bigint;
  // redemption fee notes times the redemption rate, scaled by PRECISION
  feeNumerator: bigint;
  update?: Update;
};

function assert(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(`exceed-finance: ${message}`);
}

// same layout as the TVL adapter's decoder
function decodePair(data: Buffer): Pair {
  let o = 8 + 2; // anchor discriminator, two bumps
  const baseMint = base58Encode(data.subarray(o, o + 32)); o += 32;
  const baseDecimals = data[o]; o += 1;
  const noteMint = base58Encode(data.subarray(o, o + 32)); o += 32;
  const noteDecimals = data[o]; o += 1;
  o += 4 + data.readUInt32LE(o); // symbol
  const intervalRate = data.readBigUInt64LE(o); o += 8;
  const secondsPerInterval = BigInt(data.readInt32LE(o)); o += 4;
  o += 8; // initial exchange rate
  const lastRate = data.readBigUInt64LE(o); o += 8;
  const lastTimestamp = data.readBigInt64LE(o);
  assert(secondsPerInterval > 0n, "pair has no accrual interval");
  assert(intervalRate >= PRECISION && lastRate > 0n, "pair rate did not decode");
  return { baseMint, baseDecimals, noteMint, noteDecimals, intervalRate, secondsPerInterval, lastRate, lastTimestamp };
}

// the program compounds in 64.64 fixed point, truncating each step
function compounded(intervalRate: bigint, intervals: bigint): bigint {
  const one = 1n << 64n;
  let factor = (intervalRate << 64n) / PRECISION;
  let result = one;
  for (let n = intervals; n > 0n; n >>= 1n) {
    if (n & 1n) result = (result * factor) >> 64n;
    factor = (factor * factor) >> 64n;
  }
  return (result * PRECISION) >> 64n;
}

// compounding per full interval, linear within the current one
function totalRate(c: Checkpoint, timestamp: bigint): bigint {
  const elapsed = timestamp - c.lastTimestamp;
  if (elapsed <= 0n) return PRECISION;
  const linear = ((c.intervalRate - PRECISION) * (elapsed % c.secondsPerInterval)) / c.secondsPerInterval;
  return compounded(c.intervalRate, elapsed / c.secondsPerInterval) + linear;
}

const rateAt = (c: Checkpoint, timestamp: bigint) => (c.lastRate * totalRate(c, timestamp)) / PRECISION;

// update_pair_yield logs the old schedule and the rate it reached, the old lastRate is the unique inverse
function previousCheckpoint(log: RateLog, clock: bigint, secondsPerInterval: bigint): Checkpoint {
  const lastRate = (log.rate * PRECISION + log.totalRate - 1n) / log.totalRate;
  return { intervalRate: log.intervalRate, secondsPerInterval, lastRate, lastTimestamp: clock - log.elapsed };
}

function tokenOp(data: Buffer, accounts: string[], mintOf: Record<string, string>): TokenOp | undefined {
  // spl-token tags: 3 Transfer, 12 TransferChecked, 7 MintTo, 14 MintToChecked, 8 Burn, 15 BurnChecked
  const amount = () => data.readBigUInt64LE(1);
  if (data[0] === 3) return { kind: "transfer", mint: mintOf[accounts[0]], amount: amount() };
  if (data[0] === 12) return { kind: "transfer", mint: accounts[1], amount: amount() };
  if (data[0] === 7 || data[0] === 14) return { kind: "mint", mint: accounts[0], amount: amount() };
  if (data[0] === 8 || data[0] === 15) return { kind: "burn", mint: accounts[1], amount: amount() };
  return undefined;
}

// splits a transaction into the program's top-level calls and the token ops of every other instruction
function parseTransaction(tx: any, signature: string): { frames: Frame[]; otherOps: TokenOp[] } {
  const message = tx.transaction.message;
  const loaded = tx.meta.loadedAddresses ?? { writable: [], readonly: [] };
  const keys: string[] = [...message.accountKeys, ...loaded.writable, ...loaded.readonly];
  const mintOf: Record<string, string> = {};
  for (const b of [...tx.meta.preTokenBalances, ...tx.meta.postTokenBalances]) mintOf[keys[b.accountIndex]] = b.mint;
  const inner: Record<number, any[]> = {};
  for (const group of tx.meta.innerInstructions ?? []) inner[group.index] = group.instructions;

  const frames: Frame[] = [];
  const otherOps: TokenOp[] = [];
  message.instructions.forEach((ix: any, index: number) => {
    const isProgram = keys[ix.programIdIndex] === PROGRAM;
    const ops: TokenOp[] = [];
    for (const call of [...(isProgram ? [] : [ix]), ...(inner[index] ?? [])]) {
      assert(call === ix || keys[call.programIdIndex] !== PROGRAM, `program called through another program in ${signature}`);
      if (keys[call.programIdIndex] !== TOKEN_PROGRAM) continue;
      const op = tokenOp(Buffer.from(base58Decode(call.data)), call.accounts.map((i: number) => keys[i]), mintOf);
      if (op) ops.push(op);
    }
    if (!isProgram) { otherOps.push(...ops); return; }
    frames.push({ data: Buffer.from(base58Decode(ix.data)), accounts: ix.accounts.map((i: number) => keys[i]), tokenOps: ops, rateLogs: [], events: [] });
  });

  // some old transactions come back without logs
  if (!Array.isArray(tx.meta.logMessages)) return { frames, otherOps };
  // a log line belongs to a program call only at depth 1
  const stack: string[] = [];
  let frame = -1;
  let pending: Partial<RateLog> = {};
  for (const line of tx.meta.logMessages) {
    if (line === "Log truncated") {
      assert(frames.length === 0, `truncated logs in ${signature}`);
      break;
    }
    const invoked = line.match(/^Program (\S+) invoke \[(\d+)\]$/);
    if (invoked) {
      stack.push(invoked[1]);
      assert(Number(invoked[2]) === stack.length, `unbalanced logs in ${signature}`);
      if (invoked[1] === PROGRAM && stack.length === 1) frame++;
      continue;
    }
    if (/^Program \S+ (success|failed)/.test(line)) { stack.pop(); continue; }
    if (stack.length !== 1 || stack[0] !== PROGRAM) continue;
    assert(frame >= 0 && frame < frames.length, `log frames do not match instructions in ${signature}`);
    const value = (prefix: string) => (line.startsWith(prefix) ? BigInt(line.slice(prefix.length)) : undefined);
    const elapsed = value("Program log: Elapsed time: ");
    const intervalRate = value("Program log: Interval Rate: ");
    const total = value("Program log: Total rate: ");
    const rate = value("Program log: New exchange rate: ");
    if (elapsed !== undefined) pending = { elapsed };
    if (intervalRate !== undefined) pending.intervalRate = intervalRate;
    if (total !== undefined) pending.totalRate = total;
    if (rate !== undefined) {
      assert(pending.elapsed !== undefined && pending.intervalRate !== undefined && pending.totalRate !== undefined, `incomplete rate log in ${signature}`);
      frames[frame].rateLogs.push({ ...pending, rate } as RateLog);
      pending = {};
    }
    if (line.startsWith("Program data: ")) frames[frame].events.push(Buffer.from(line.slice("Program data: ".length), "base64"));
  }
  assert(frame + 1 === frames.length, `log frames do not match instructions in ${signature}`);
  return { frames, otherOps };
}

function decodeEffect(tx: any, signature: string, pairAddress: string, pair: Pair): Effect {
  assert(!!tx?.meta && tx.meta.err === null && typeof tx.blockTime === "number", `rpc returned no usable transaction for ${signature}`);
  const effect: Effect = { signature, slot: tx.slot, timestamp: BigInt(tx.blockTime), holderDelta: 0n, feeNumerator: 0n };
  const { frames, otherOps } = parseTransaction(tx, signature);

  // outside the program notes only move between holders or get burnt by them
  for (const op of otherOps.filter((o) => o.mint === pair.noteMint)) {
    assert(op.kind !== "mint", `notes minted outside the program in ${signature}`);
    if (op.kind === "burn") effect.holderDelta -= op.amount;
  }

  for (const frame of frames) {
    const ops = frame.tokenOps.filter((o) => o.mint === pair.noteMint);
    if (!frame.accounts.includes(pairAddress)) {
      assert(ops.length === 0, `another pair moved these notes in ${signature}`);
      continue;
    }
    const discriminator = frame.data.subarray(0, 8).toString("hex");
    const instruction = INSTRUCTIONS[discriminator];
    assert(!!instruction, `unknown instruction ${discriminator} in ${signature}`);
    assert(ops.every((o) => ALLOWED_OPS[instruction.flow].includes(o.kind)), `${instruction.name} moved notes unexpectedly in ${signature}`);
    const moved = ops.reduce((sum, o) => sum + o.amount, 0n);
    if (instruction.flow === "mint" || instruction.flow === "return") effect.holderDelta += moved;
    if (instruction.flow === "tender") effect.holderDelta -= moved;

    if (instruction.name === "execute_withdraw") {
      const events = frame.events.filter((e) => e.subarray(0, 8).toString("hex") === EXECUTE_WITHDRAW_EVENT);
      assert(events.length === 1, `execute_withdraw without one event in ${signature}`);
      const [fee, burned, paid] = [8, 16, 24].map((offset) => events[0].readBigUInt64LE(offset));
      assert(burned > 0n, `execute_withdraw without burned notes in ${signature}`);
      // paid / burned is the redemption rate
      effect.feeNumerator += (fee * paid * PRECISION) / burned;
    }
    if (instruction.name === "update_pair_yield") {
      assert(frame.rateLogs.length === 1 && frame.data.length === 16, `update_pair_yield layout changed in ${signature}`);
      effect.update = { kind: "yield", log: frame.rateLogs[0] };
    } else if (instruction.name === "create_pair") effect.update = { kind: "create" };
  }
  return effect;
}

// successful transactions on the pair or note mint after `after`, up to `maxSlot`, oldest first
async function signaturesAfter(addresses: string[], after: number, maxSlot: number): Promise<string[]> {
  const found = new Map<string, number>();
  for (const address of addresses) {
    let before: string | undefined;
    for (let page = 0; ; page++) {
      assert(page < MAX_SIGNATURE_PAGES, `more than ${MAX_SIGNATURE_PAGES} signature pages for ${address}`);
      const batch = await getSignaturesForAddress({ address, limit: SIGNATURE_PAGE_SIZE, before, commitment: COMMITMENT });
      for (const s of batch) {
        assert(typeof s.blockTime === "number", `signature ${s.signature} has no block time`);
        if (s.blockTime > after && s.slot <= maxSlot && s.err === null) found.set(s.signature, s.slot);
      }
      const oldest = batch[batch.length - 1];
      if (batch.length < SIGNATURE_PAGE_SIZE || (oldest.blockTime as number) <= after) break;
      before = oldest.signature;
    }
  }
  return [...found.entries()].sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1)).map(([signature]) => signature);
}

async function readPair(pairAddress: string) {
  const res = await solanaRpc("getAccountInfo", [pairAddress, { encoding: "base64", commitment: COMMITMENT }]);
  assert(res?.value?.owner === PROGRAM, `pair ${pairAddress} not found`);
  return { slot: Number(res.context.slot), pair: decodePair(Buffer.from(res.value.data[0], "base64")) };
}

// notes in token accounts not owned by the pair or a program account
async function readHolderNotes(pairAddress: string, noteMint: string) {
  const res = await getProgramAccounts({
    programId: TOKEN_PROGRAM,
    filters: [{ dataSize: 165 }, { memcmp: { offset: 0, bytes: noteMint } }],
    dataSlice: { offset: 32, length: 40 }, // owner, amount
    withContext: true,
    commitment: COMMITMENT,
  });
  const accounts = res.value.map(({ account }) => {
    const data = Buffer.from(account.data[0], "base64");
    return { owner: base58Encode(data.subarray(0, 32)), amount: data.readBigUInt64LE(32) };
  });
  const owners = [...new Set(accounts.map((a) => a.owner))];
  const ownerInfos = await getAccounts({ accounts: owners, dataSlice: { offset: 0, length: 0 }, commitment: COMMITMENT });
  assert(ownerInfos.length === owners.length, "owner lookup returned a different count");
  const programOwned = new Set(owners.filter((owner, i) => owner === pairAddress || ownerInfos[i]?.owner === PROGRAM));
  assert(programOwned.has(pairAddress), "pair note vault not found");
  const notes = accounts.filter((a) => !programOwned.has(a.owner)).reduce((sum, a) => sum + a.amount, 0n);
  return { slot: Number(res.context.slot), notes };
}

// rate schedules rebuilt backwards from the pair account through each update_pair_yield, oldest first
function scheduleChain(effects: Effect[], pairSnap: { slot: number; pair: Pair }): Checkpoint[] {
  const chain: Checkpoint[] = [pairSnap.pair];
  for (const e of [...effects].reverse()) {
    if (!e.update || e.slot > pairSnap.slot) continue;
    if (e.update.kind === "create") break;
    const after = chain[chain.length - 1];
    chain.push(previousCheckpoint(e.update.log, after.lastTimestamp, after.secondsPerInterval));
  }
  return chain.reverse();
}

function rateOnChain(chain: Checkpoint[], timestamp: bigint): bigint {
  let k = 0;
  while (k + 1 < chain.length && chain[k + 1].lastTimestamp <= timestamp) k++;
  return rateAt(chain[k], timestamp);
}

async function fetchNote(options: FetchOptions, pairAddress: string) {
  // (from - 1, to] so consecutive windows tile
  const from = BigInt(options.fromTimestamp - 1);
  const to = BigInt(options.toTimestamp);
  const pairSnap = await readPair(pairAddress);
  const { pair } = pairSnap;
  assert(pair.noteDecimals === pair.baseDecimals, "note and base decimals differ");
  const holderSnap = await readHolderNotes(pairAddress, pair.noteMint);
  const snapshotTime = await solanaRpc("getBlockTime", [Math.min(pairSnap.slot, holderSnap.slot)]);
  assert(typeof snapshotTime === "number" && BigInt(snapshotTime) > to, "window ends after the finalized snapshot");

  const signatures = await signaturesAfter([pairAddress, pair.noteMint], Number(from), Math.max(pairSnap.slot, holderSnap.slot));
  const { results, errors } = await PromisePool.withConcurrency(TRANSACTION_CONCURRENCY).for(signatures).process(async (signature: string) => {
    const tx = await sdk.chains.svm.call({
      method: "getTransaction",
      params: [signature, { encoding: "json", maxSupportedTransactionVersion: 0 }],
      commitment: COMMITMENT,
      retries: TRANSACTION_RETRIES,
      timeout: TRANSACTION_TIMEOUT_MS,
    });
    return decodeEffect(tx, signature, pairAddress, pair);
  });
  if (errors.length) throw errors[0];
  const order = new Map(signatures.map((s, i) => [s, i]));
  const effects = results.sort((a, b) => (order.get(a.signature) as number) - (order.get(b.signature) as number));

  const chain = scheduleChain(effects, pairSnap);

  // holder notes at the window start, then interest split at each change
  let notes = holderSnap.notes;
  for (const e of [...effects].reverse()) {
    if (e.slot <= holderSnap.slot) notes -= e.holderDelta;
    // the replay reaches the pair's creation with no notes outstanding
    assert(e.update?.kind !== "create" || notes === 0n, "notes held before the pair was created");
  }
  let interestNumerator = 0n;
  let feeNumerator = 0n;
  let last = from;
  for (const e of effects) {
    if (e.timestamp > to) break;
    feeNumerator += e.feeNumerator;
    if (e.holderDelta === 0n) continue;
    interestNumerator += notes * (rateOnChain(chain, e.timestamp) - rateOnChain(chain, last));
    notes += e.holderDelta;
    last = e.timestamp;
  }
  interestNumerator += notes * (rateOnChain(chain, to) - rateOnChain(chain, last));

  const dailyFees = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const dailyRevenue = options.createBalances();
  dailyFees.add(pair.baseMint, interestNumerator / PRECISION, LABELS.interest);
  dailySupplySideRevenue.add(pair.baseMint, interestNumerator / PRECISION, LABELS.interestToHolders);
  dailyFees.add(pair.baseMint, feeNumerator / PRECISION, LABELS.redemptionFees);
  dailyRevenue.add(pair.baseMint, feeNumerator / PRECISION, LABELS.redemptionFeesToIssuer);
  return { dailyFees, dailySupplySideRevenue, dailyRevenue, dailyProtocolRevenue: dailyRevenue.clone() };
}

export function exceedNoteAdapter({ pair, note, start }: { pair: string; note: string; start: string }): SimpleAdapter {
  return {
    version: 2,
    // each run replays transactions from the window start to now
    pullHourly: false,
    chains: [CHAIN.SOLANA],
    start,
    fetch: (options: FetchOptions) => fetchNote(options, pair),
    methodology: {
      Fees: `Interest credited to ${note} holders at the note's fixed rate, plus the 0.20% redemption fee kept on each paid redemption. Exceed's portfolio income above the note rate is earned off-chain and is not included.`,
      SupplySideRevenue: `Interest credited to ${note} holders at the note's fixed rate, on notes not tendered for redemption, from the on-chain rate schedule.`,
      Revenue: `The redemption fee Exceed keeps on each paid ${note} redemption. Exceed's net spread over the note rate is off-chain and not included.`,
      ProtocolRevenue: `The redemption fee Exceed keeps on each paid ${note} redemption.`,
    },
    breakdownMethodology: {
      Fees: {
        [LABELS.interest]: `Interest accrued on ${note} held outside the program, from the rate schedule in the note's on-chain pair account.`,
        [LABELS.redemptionFees]: `Fee notes the program withholds from each paid ${note} redemption (0.20% of the notes tendered, 1.50% from 2026-10-07 to 2026-10-11), valued at the redemption rate.`,
      },
      SupplySideRevenue: {
        [LABELS.interestToHolders]: `Interest accrued to ${note} holders at the fixed rate.`,
      },
      Revenue: {
        [LABELS.redemptionFeesToIssuer]: `Redemption fee notes the program withholds for Exceed.`,
      },
      ProtocolRevenue: {
        [LABELS.redemptionFeesToIssuer]: `Redemption fee notes the program withholds for Exceed.`,
      },
    },
  } as SimpleAdapter;
}
