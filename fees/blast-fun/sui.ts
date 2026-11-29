import { getCheckpointBeforeWindow, graphqlCall } from "../../helpers/sui";

// Canonical Blast launchpad, core, presale and treasury deployment: https://github.com/interest-protocol/blast-v2-contracts/blob/main/deployments/sui/mainnet/2026-11-06-canonical-launch-stack.json
const LAUNCHPAD = "0x9c2cef371c0e80648136f7ae65378ac9476e3fdb860538d00290e6e4f975b192";
const CORE = "0xd70a8d11582fd1997380bc59bfd56a2f9028ebe11da74514ea3d386258d932fc";
const PRESALE = "0x1f44a8e9fab4380228fe9c1bcc27d99b7f6ea76a8e18b5c178ca18cd46fb33c4";
// Cetus package and both recognized receipt type names are documented by Blast's reference decoder:
// https://github.com/interest-protocol/blast-fun/blob/8563d50b836559b2a83a3cc74f2c5b085022f612/packages/core/src/modules/defillama/frontend-fees.ts#L10-L13
const CETUS = "0xffd4058af7d6f6d66c335930cced8c91e38ec943e2392232aee27e8127e684e9";
// Reviewed Aftermath DAO swap package:
// https://github.com/interest-protocol/blast-fun/blob/8563d50b836559b2a83a3cc74f2c5b085022f612/packages/core/src/modules/sponsor/aftermath-dao.ts#L18-L24
const AFTERMATH = "0x5ad6890968efcf3d20899e0cec735214f1067b96e77e77d86408989998468bb2";
// Canonical treasury recipient in the Blast deployment manifest above.
const TREASURY = "0x818d6d7026632f82367a9ca2413a5bb28aeec2a1b8dedca919ef812577b4d0a2";
// Published receiver policy evidence only (never fetched by the adapter):
// https://www.blast.fun/api/v1/defillama/metrics?date=2026-11-21
// https://www.blast.fun/api/v1/defillama/metrics?date=2026-11-22
const PREVIOUS_RECIPIENT = "0x9420f27f4c8b33563eade002658e4c6dbe9437bd5ae1bececd61f8e91dc2c951";
// Sui checkpoint 347804859 was 2026-11-22T00:00:00.082Z; its predecessor was
// 2026-11-21T23:59:59.842Z. This is the first checkpoint of the new policy day.
// https://suiscan.xyz/mainnet/checkpoint/347804859
const RECIPIENT_CHANGE = 347804859;
// Sui mainnet chainIdentifier equals checkpoint zero's digest on graphql.mainnet.sui.io.
// https://suiscan.xyz/mainnet/checkpoint/0
const MAINNET = "4btiuiMPvEENsttpZC7CZ53DruC3MAgfznDbASZ7DR6S";
// Lower bound for creation-receipt fallback, not a deployment checkpoint.
// Sui checkpoint 341000000 (Nov 2, 22:44:12.916 UTC) precedes the Nov 6 manifest.
// https://suiscan.xyz/mainnet/checkpoint/341000000
const BEFORE_DEPLOYMENT = 341000000;
const SUI = "sui:0x2::sui::SUI";
// Operational bound per cursor stream (up to 25,000 events or 10,000 receiver
// transactions at the configured page sizes). Exceeding it aborts, never truncates totals.
const PAGE_CAP = 500;
const LAUNCH_EVENTS = LAUNCHPAD + "::events::";
const LAUNCH_CREATED = LAUNCH_EVENTS + "LaunchCreated";
const PRESALE_WITNESS = PRESALE + "::blast_presale_package::PackageWitness";

type Page<T> = { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: T[] };
type Event = { sequenceNumber: number; contents: { type: { repr: string }; json: Record<string, unknown> }; transactionModule?: { package: { address: string } } };
type TimedEvent = Event & { transaction: { digest: string; effects: { checkpoint: { sequenceNumber: number } } } };
type Window = { first: number; end: number };
type Source = "creation" | "curve_swaps" | "migration" | "presale_raise" | "cetus" | "aftermath";
type Receipt = { source: Source; token: string; retained: bigint; supply: bigint; unresolved?: boolean };
type Read = (query: string, variables?: Record<string, unknown>) => Promise<any>;

const eventFields = "sequenceNumber contents{type{repr} json}";
const info = "pageInfo{hasNextPage endCursor}";

async function* pages<T>(read: (cursor: string | null) => Promise<Page<T>>) {
  let cursor: string | null = null;
  for (let i = 0; i < PAGE_CAP; i++) {
    const p = await read(cursor);
    if (!p || !Array.isArray(p.nodes) || typeof p.pageInfo?.hasNextPage !== "boolean") throw Error("Blast Fun: incomplete Sui page");
    yield* p.nodes;
    if (!p.pageInfo.hasNextPage) return;
    if (!p.pageInfo.endCursor || p.pageInfo.endCursor === cursor) throw Error("Blast Fun: invalid Sui cursor");
    cursor = p.pageInfo.endCursor;
  }
  throw Error("Blast Fun: Sui page limit exceeded");
}

function typeList(text: string): string[] {
  const out: string[] = [];
  let start = 0, depth = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "<") depth++;
    if (text[i] === ">" && --depth < 0) throw Error("Blast Fun: invalid type arguments");
    if (text[i] === "," && depth === 0) {
      out.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  if (depth !== 0) throw Error("Blast Fun: invalid type arguments");
  out.push(text.slice(start).trim());
  if (out.some(x => !x)) throw Error("Blast Fun: empty type argument");
  return out;
}

function moveType(value: string, level = 0): string {
  if (level > 16) throw Error("Blast Fun: Move type nesting limit");
  const matches = /^(?:0x)?([0-9a-f]{1,64})(::[a-z_]\w*::[a-z_]\w*)(?:<(.+)>)?$/i.exec(value);
  if (matches) {
    const name = "0x" + matches[1].toLowerCase().padStart(64, "0") + matches[2];
    return matches[3] ? name + "<" + typeList(matches[3]).map(v => moveType(v, level + 1)).join(",") + ">" : name;
  }
  if (level && /^(?:address|bool|signer|u8|u16|u32|u64|u128|u256)$/.test(value)) return value;
  if (level && value.startsWith("vector<") && value.endsWith(">")) {
    const args = typeList(value.slice(7, -1));
    if (args.length === 1) return "vector<" + moveType(args[0], level + 1) + ">";
  }
  throw Error("Blast Fun: invalid fee coin type");
}

export function canonicalSuiCoin(type: unknown): string {
  if (typeof type !== "string") throw Error("Blast Fun: invalid fee coin");
  const normalized = moveType(type.trim());
  if (normalized === "0x" + "2".padStart(64, "0") + "::sui::SUI") return SUI;
  return "sui:" + normalized;
}

function eventCoins(type: string, expected: string): [string, string] {
  if (!type.startsWith(expected + "<") || !type.endsWith(">")) throw Error("Blast Fun: unexpected Sui event type");
  const args = typeList(type.slice(expected.length + 1, -1));
  if (args.length !== 2) throw Error("Blast Fun: unexpected fee event types");
  return [canonicalSuiCoin(args[0]), canonicalSuiCoin(args[1])];
}

function amount(x: unknown): bigint {
  if (typeof x !== "string" || !/^(0|[1-9][0-9]*)$/.test(x)) throw Error("Blast Fun: invalid atomic amount");
  return BigInt(x);
}

function address(x: unknown): string {
  if (typeof x !== "string" || !/^0x[0-9a-f]{64}$/.test(x)) throw Error("Blast Fun: invalid Sui address");
  return x;
}

function partnered(p: Record<string, unknown>): boolean {
  if (p.partner_id === null) return false;
  address(p.partner_id);
  return true;
}

async function firstCheckpoint(ts: number, read: Read): Promise<number> {
  // The SDK returns a whole-second lower anchor. Verify the precise millisecond boundary on chain.
  const anchor = (await getCheckpointBeforeWindow(ts)).sequenceNumber;
  const keys = Array.from({ length: 16 }, (_, n) => `c${n}:checkpoint(sequenceNumber:${anchor + n}){sequenceNumber timestamp}`);
  const found = await read("{" + keys.join(" ") + "}");
  const times = keys.map((_, n) => found["c" + n]);
  const i = times.findIndex(c => c && Date.parse(c.timestamp) >= ts * 1000);
  if (i < 1 || times[i]?.sequenceNumber !== anchor + i || times[i - 1]?.sequenceNumber !== anchor + i - 1 ||
      !(Date.parse(times[i - 1]?.timestamp) < ts * 1000)) throw Error("Blast Fun: Sui checkpoint boundary unavailable");
  return anchor + i;
}

async function validateArchive(w: Window, read: Read) {
  const { chainIdentifier, serviceConfig } = await read(`{chainIdentifier serviceConfig{
    e:availableRange(type:"Query",field:"events",filters:["type","afterCheckpoint","beforeCheckpoint"]){first{sequenceNumber} last{sequenceNumber}}
    t:availableRange(type:"Query",field:"transactions",filters:["affectedAddress","afterCheckpoint","beforeCheckpoint"]){first{sequenceNumber} last{sequenceNumber}}
    l:availableRange(type:"Query",field:"transactions",filters:["affectedObject","afterCheckpoint","beforeCheckpoint"]){first{sequenceNumber} last{sequenceNumber}}
    j:availableRange(type:"Transaction",field:"transactionJson"){first{sequenceNumber} last{sequenceNumber}}
    p:availableRange(type:"TransactionEffects",field:"events"){first{sequenceNumber} last{sequenceNumber}}
  }}`);
  if (chainIdentifier !== MAINNET || ["e", "t", "l", "j", "p"].some(key => {
    const r = serviceConfig?.[key];
    return !(r?.first?.sequenceNumber <= w.first && r?.last?.sequenceNumber >= w.end - 1);
  })) throw Error("Blast Fun: Sui archive does not cover the fee window");
}

function windowFilter(w: Window) {
  return { afterCheckpoint: w.first - 1, beforeCheckpoint: w.end };
}

async function eventRows(type: string, w: Window, read: Read): Promise<TimedEvent[]> {
  const rows: TimedEvent[] = [];
  const seen = new Set<string>();
  for await (const e of pages<TimedEvent>(async c => (await read(`query($f:EventFilter!,$c:String){
    events(first:50,filter:$f,after:$c){${info} nodes{${eventFields} transaction{digest effects{checkpoint{sequenceNumber}}}}}
  }`, { f: { type, ...windowFilter(w) }, c })).events)) {
    const cp = e.transaction?.effects?.checkpoint?.sequenceNumber;
    const id = e.transaction?.digest + ":" + e.sequenceNumber;
    if (!Number.isSafeInteger(cp) || cp < w.first || cp >= w.end || !e.transaction?.digest ||
        !Number.isSafeInteger(e.sequenceNumber) || seen.has(id)) throw Error("Blast Fun: invalid Sui event identity");
    seen.add(id);
    rows.push(e);
  }
  return rows;
}

async function* txEvents(digest: string, first: Page<Event>, read: Read, emitter = false) {
  const fields = eventFields + (emitter ? " transactionModule{package{address}}" : "");
  yield* pages<Event>(async c => c === null ? first : (await read(`query($d:String!,$c:String!){
    transaction(digest:$d){effects{events(first:25,after:$c){${info} nodes{${fields}}}}}
  }`, { d: digest, c })).transaction.effects.events);
}

type Launch = { pair: [string, string]; hasPartner: boolean; createdAt?: number };
function launchInfo(e: TimedEvent): Launch {
  return {
    pair: eventCoins(e.contents.type.repr, LAUNCH_CREATED),
    hasPartner: partnered(e.contents.json),
    createdAt: e.transaction.effects.checkpoint.sequenceNumber,
  };
}

async function launchInfoAt(id: string, end: number, read: Read): Promise<Launch> {
  // The canonical Launch's type and partner_id never change after finalization;
  // migration retains the shared object. This point read avoids historical
  // event-index retention limiting future reports for still-active old curves.
  const { object } = await read(`query($id:SuiAddress!){
    object(address:$id){asMoveObject{contents{type{repr} json}}}
  }`, { id });
  const contents = object?.asMoveObject?.contents;
  if (contents) {
    if (contents.json?.id !== id) throw Error("Blast Fun: launch object identity mismatch");
    return {
      pair: eventCoins(contents.type.repr, LAUNCHPAD + "::launch::Launch"),
      hasPartner: partnered(contents.json),
    };
  }

  // If the shared object is unavailable, fall back to the finalized creation
  // receipt. A pruned or missing creation must not turn into unpartnered fees.
  const { transactions } = await read(`query($f:TransactionFilter!){
    transactions(first:1,filter:$f){nodes{digest effects{status checkpoint{sequenceNumber} events(first:25){${info} nodes{${eventFields}}}}}}
  }`, { f: { affectedObject: id, afterCheckpoint: BEFORE_DEPLOYMENT, beforeCheckpoint: end } });
  const tx = transactions?.nodes?.[0];
  const cp = tx?.effects?.checkpoint?.sequenceNumber;
  if (tx?.effects?.status === "SUCCESS" && Number.isSafeInteger(cp) && cp > BEFORE_DEPLOYMENT && cp < end) {
    for await (const e of txEvents(tx.digest, tx.effects.events, read)) {
      if (e.contents.type.repr.startsWith(LAUNCH_CREATED + "<") && e.contents.json.launch_id === id)
        return launchInfo({ ...e, transaction: { digest: tx.digest, effects: { checkpoint: tx.effects.checkpoint } } });
    }
  }
  throw Error("Blast Fun: original launch identity unavailable for " + id);
}

async function nativeReceipts(w: Window, read: Read): Promise<Receipt[]> {
  const types = ["LaunchCreated", "Bought", "Sold", "ProtocolFeesAccrued"].map(t => LAUNCH_EVENTS + t);
  const [created, bought, sold, migrations, payments] = await Promise.all([...types, CORE + "::blast_core_events::ProtocolFeesPaid"].map(t => eventRows(t, w, read)));
  const receipts: Receipt[] = [];
  const add = (source: Source, token: string, retained: bigint, supply: bigint, hasPartner: boolean) => {
    if (retained || supply) receipts.push({ source, token, retained, supply, unresolved: hasPartner && retained > 0n });
  };
  const launches = new Map<string, Launch>();
  for (const e of created) {
    const p = e.contents.json, id = address(p.launch_id);
    if (launches.has(id)) throw Error("Blast Fun: duplicated launch");
    const initial = launchInfo(e);
    launches.set(id, initial);
    add("creation", SUI, amount(p.creation_fee), 0n, initial.hasPartner);
  }
  const needed = new Set([...bought, ...sold, ...migrations].map(e => address(e.contents.json.launch_id)).filter(id => !launches.has(id)));
  const ids = [...needed];
  for (let i = 0; i < ids.length; i += 5) {
    const batch = ids.slice(i, i + 5);
    const rows = await Promise.all(batch.map(id => launchInfoAt(id, w.end, read)));
    batch.forEach((id, j) => launches.set(id, rows[j]));
  }
  const launchFor = (e: TimedEvent) => {
    const initial = launches.get(address(e.contents.json.launch_id));
    if (!initial || (initial.createdAt !== undefined && initial.createdAt > e.transaction.effects.checkpoint.sequenceNumber))
      throw Error("Blast Fun: fee predates its launch");
    return initial;
  };
  for (const [kind, events] of [["Bought", bought], ["Sold", sold]] as const) {
    for (const e of events) {
      const initial = launchFor(e), p = e.contents.json;
      const types = eventCoins(e.contents.type.repr, LAUNCH_EVENTS + kind);
      if (types.join() !== initial.pair.join()) throw Error("Blast Fun: curve coin mismatch");
      const hasPartner = initial.hasPartner;
      add("curve_swaps", types[0], amount(p.protocol_meme_fee), amount(p.creator_meme_fee), hasPartner);
      add("curve_swaps", types[1], amount(p.protocol_quote_fee), amount(p.creator_quote_fee), hasPartner);
    }
  }
  for (const e of migrations) {
    const initial = launchFor(e);
    if (eventCoins(e.contents.type.repr, LAUNCH_EVENTS + "ProtocolFeesAccrued").join() !== initial.pair.join())
      throw Error("Blast Fun: migration coin mismatch");
    // The meme leg is initial issuance, not a payment by users.
    add("migration", initial.pair[1], amount(e.contents.json.quote_amount), 0n, initial.hasPartner);
  }
  for (const e of payments) {
    const p = e.contents.json;
    if (typeof p.package_witness !== "string") throw Error("Blast Fun: invalid fee witness");
    if (p.package_witness.replace(/^(?:0x)?/, "0x") !== PRESALE_WITNESS) continue;
    const [, quote] = eventCoins(e.contents.type.repr, CORE + "::blast_core_events::ProtocolFeesPaid");
    add("presale_raise", quote, amount(p.quote_amount), amount(p.partner_quote_amount), false);
  }
  return receipts;
}

type Arg = { kind?: string; input?: number; result?: number; subresult?: number };
type MoveCall = { package: string; module: string; function: string; arguments: Arg[]; typeArguments: string[] };
type Tx = {
  digest: string;
  kind?: { kind?: string; programmableTransaction?: {
    inputs: { kind: string; pure?: string; objectId?: string }[];
    commands: { moveCall?: MoveCall; splitCoins?: { coin: Arg; amounts: Arg[] }; transferObjects?: { objects: Arg[]; address: Arg } }[];
  } };
};

// In swap::swap_exact_in<Lp, CoinIn, CoinOut> the first seven arguments are
// the shared pool, version, registry, fee vault, treasury, insurance and referral vault.
// The pool varies; the other six and the 10-argument function shape are pinned here:
// https://github.com/interest-protocol/blast-fun/blob/8563d50b836559b2a83a3cc74f2c5b085022f612/packages/core/src/modules/sponsor/aftermath-dao.ts#L18-L64
const DAO_OBJECTS = [
  null,
  "0xb4bfb0f917f12ad2a772bea9b4f22431f6f5f9653162c3ae6fae5b99b21392b7",
  "0xfcc774493db2c45c79f688f88d28023a3e7d98e4ee9f48bbf5c7990f651577ae",
  "0xf194d9b1bcad972e45a7dd67dd49b3ee1e3357a00a50850c52cd51bb450e13b4",
  "0x28e499dff5e864a2eafe476269a4f5035f1c16f338da7be18b103499abf271ce",
  "0xf0c40d67b078000e18032334c3325c47b9ec9f3d9ae4128be820d54663d14e3b",
  "0x35d35b0e5b177593d8c3a801462485572fc30861e6ce96a55af6dc4730709278",
];
const result = (a?: Arg) => a?.kind === "RESULT" && (a.subresult === undefined || a.subresult === 0) ? a.result : undefined;
const target = (call?: MoveCall) => call && call.module + "::" + call.function;

// Count the literal fee split from a successful DAO swap, not deposits to the fee wallet.
export function readAftermathReceipt(tx: Tx, digest: string, receiver: string): Receipt[] {
  if (tx?.digest !== digest) throw Error("Blast Fun: Sui transaction JSON missing or mismatched");
  if (typeof tx.kind?.kind !== "string" || !tx.kind.kind) throw Error("Blast Fun: missing transaction kind");
  if (tx.kind.kind !== "PROGRAMMABLE_TRANSACTION") return [];
  const ptb = tx.kind.programmableTransaction;
  if (!ptb || !Array.isArray(ptb.inputs) || !Array.isArray(ptb.commands)) throw Error("Blast Fun: incomplete transaction commands");
  const { inputs, commands } = ptb;
  const at = (a?: Arg) => a?.kind === "INPUT" && a.input !== undefined ? inputs[a.input] : undefined;
  const pure = (a?: Arg) => {
    const x = at(a);
    return x?.kind === "PURE" && typeof x.pure === "string" ? Buffer.from(x.pure, "base64") : undefined;
  };
  const reviewed = (call?: MoveCall): boolean => Boolean(call?.package === AFTERMATH &&
    target(call) === "swap::swap_exact_in" && call.arguments.length === 10 && call.typeArguments.length === 3 &&
    DAO_OBJECTS.every((id, i) => {
      const arg = at(call.arguments[i]);
      return arg?.kind === "SHARED" && (id === null || arg.objectId === id);
    }));
  return commands.flatMap((cmd, i) => {
    const t = cmd.transferObjects, split = commands[i - 1]?.splitCoins, out = commands[i - 2]?.moveCall;
    if (!t || t.objects.length !== 1 || "0x" + pure(t.address)?.toString("hex") !== receiver ||
        result(t.objects[0]) !== i - 1 || !split || split.amounts.length !== 1 ||
        result(split.coin) !== i - 2 || !out) return [];
    let output: string | undefined;
    if (reviewed(out)) output = out.typeArguments[2];
    else if (out.package === CETUS && target(out) === "router::confirm_swap_v3") {
      const c = result(out.arguments[0]);
      const ctx = c !== undefined && c < i - 2 ? commands[c]?.moveCall : undefined;
      // Cetus new_swap_context_v3: index 5 is the input coin; index 6 is
      // the fee-rate u32. Four zero BCS bytes mean no second frontend fee.
      // https://github.com/interest-protocol/blast-fun/blob/8563d50b836559b2a83a3cc74f2c5b085022f612/packages/core/src/modules/sponsor/cetus-router.ts#L1-L18
      const d = result(ctx?.arguments[5]);
      const dao = d !== undefined && c !== undefined && d < c ? commands[d]?.moveCall : undefined;
      if (ctx?.package === CETUS && target(ctx) === "router::new_swap_context_v3" &&
          pure(ctx.arguments[6])?.toString("hex") === "00000000" && dao && reviewed(dao) &&
          ctx.typeArguments[0] === dao.typeArguments[2] && ctx.typeArguments[1] === out.typeArguments[0])
        output = out.typeArguments[0];
    }
    if (!output) return [];
    const bytes = pure(split.amounts[0]);
    if (bytes?.length !== 8) return [];
    const retained = bytes.readBigUInt64LE();
    return retained ? [{ source: "aftermath" as const, token: canonicalSuiCoin(output), retained, supply: 0n }] : [];
  });
}

const CETUS_EVENTS = new Set([
  CETUS + "::router::ConfirmSwapEventV3",
  // Legacy, pre-V3 receipt type in the reference decoder linked above.
  // This recognizes the type, not an approved legacy emitting package.
  "0x33ec64e9bb369bf045ddc198c81adbf2acab424da37465d95296ee02045d2b17::router::ConfirmSwapEvent",
]);

async function frontendReceipts(w: Window, read: Read): Promise<Receipt[]> {
  const receipts: Receipt[] = [];
  const ranges: [string, Window][] = [[TREASURY, w]];
  if (w.first < RECIPIENT_CHANGE) ranges.push([PREVIOUS_RECIPIENT, { first: w.first, end: Math.min(w.end, RECIPIENT_CHANGE) }]);
  type FeeTx = { digest: string; transactionJson: Tx; effects: { status: string; checkpoint: { sequenceNumber: number }; events: Page<Event> } };
  for (const [receiver, scope] of ranges) {
    const txs = new Set<string>();
    for await (const tx of pages<FeeTx>(async c => (await read(`query($f:TransactionFilter!,$c:String){
      transactions(first:20,filter:$f,after:$c){${info} nodes{digest transactionJson effects{status checkpoint{sequenceNumber}
        events(first:25){${info} nodes{${eventFields} transactionModule{package{address}}}}}}}
    }`, { f: { affectedAddress: receiver, ...windowFilter(scope) }, c })).transactions)) {
      const cp = tx.effects?.checkpoint?.sequenceNumber;
      if (!tx.digest || txs.has(tx.digest) || !Number.isSafeInteger(cp) || cp < scope.first || cp >= scope.end)
        throw Error("Blast Fun: invalid receiver transaction");
      txs.add(tx.digest);
      if (tx.effects.status === "FAILURE") continue;
      if (tx.effects.status !== "SUCCESS") throw Error("Blast Fun: missing execution status");
      receipts.push(...readAftermathReceipt(tx.transactionJson, tx.digest, receiver));
      const seen = new Set<number>();
      for await (const e of txEvents(tx.digest, tx.effects.events, read, true)) {
        if (!Number.isSafeInteger(e.sequenceNumber) || seen.has(e.sequenceNumber)) throw Error("Blast Fun: duplicated transaction event");
        seen.add(e.sequenceNumber);
        const type = e.contents.type.repr, from = e.transactionModule?.package.address, p = e.contents.json;
        if (!CETUS_EVENTS.has(type)) {
          if (from === CETUS && type.includes("::router::ConfirmSwapEvent")) throw Error("Blast Fun: unknown Cetus fee event");
          continue;
        }
        if (address(p.fee_recipient) !== receiver) continue;
        const retained = amount(p.fee_amount);
        if (!retained) continue;
        if (from !== CETUS) throw Error("Blast Fun: unreviewed Cetus emitter");
        receipts.push({ source: "cetus", token: canonicalSuiCoin(p.target), retained, supply: 0n });
      }
    }
  }
  return receipts;
}

export async function readBlastFees(start: number, end: number): Promise<Receipt[]> {
  // Use the runner's UTC window, not provider wall-clock dates or a mutable daily snapshot.
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= end ||
      start < Date.parse("2026-11-07") / 1000 || end * 1000 > Date.now())
    throw Error("Blast Fun: invalid finalized fee window");
  const [first, exclusiveEnd] = await Promise.all([firstCheckpoint(start, graphqlCall), firstCheckpoint(end, graphqlCall)]);
  const w = { first, end: exclusiveEnd };
  if (w.first >= w.end) throw Error("Blast Fun: empty or invalid checkpoint window");
  await validateArchive(w, graphqlCall);
  const [native, frontend] = await Promise.all([nativeReceipts(w, graphqlCall), frontendReceipts(w, graphqlCall)]);
  return [...native, ...frontend];
}
