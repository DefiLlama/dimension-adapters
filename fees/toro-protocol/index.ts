import ADDRESSES from "../../helpers/coreAssets.json";
import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { queryAllium } from "../../helpers/allium";
import { assertComplete, programEventsSql, timeFilter } from "../../helpers/alliumSolanaEvents";
import { base58Encode } from "../../helpers/solana";

// Named source program in staccDOTsol/toro-protocol. Residual launch, wrap, and pair
// accounts remain after the program account closed. Live successor accepts new launches
// of the same event layouts. Both ids are scanned; vaults, mints, and pairs are discovered
// from program events, with no mint allowlist.
const NAMED_PROGRAM = "toroWtvp7DNVwSBp3RiYf3g8yydrmRUgmmvfHkwBbqG";
const LIVE_PROGRAM = "62sN5ruWpmEssLxmfwgvEPpsE9oAcUAhJgtWeDdNahHP";
const PROGRAMS = [NAMED_PROGRAM, LIVE_PROGRAM];
const SOL = ADDRESSES.solana.SOL;
// First named-program mainnet activity is 2026-12-01 04:03 UTC.
const HISTORY_START = 1796083200; // 2026-12-01 00:00 UTC

// wrap.rs MAX_COMBINED_WRAP_FEE_BPS and crates/toro-common/src/math.rs MAX_PROTOCOL_FEE_BPS.
const MAX_PROTOCOL_FEE_BPS = 5000;
// wrap.rs MAX_WATERFALL_TOP_CUT_BPS. Harvest caps the live protocol fee so protocol + tip + creator stay within this cut.
const MAX_WATERFALL_TOP_CUT_BPS = 4000;
// wrap.rs MAX_WRAP_CRANK_TIP_BPS.
const MAX_WRAP_CRANK_TIP_BPS = 250;

// Anchor event discriminators, sha256("event:<Name>")[0..8], and payload sizes in bytes.
// Offsets below are Borsh field positions after the 8-byte discriminator, from the event
// structs in programs/toro-protocol/src/{state,wrap,router,liq_manager}.rs.
const EVENT = {
  ProtocolInitialized: { discriminator: "AD7AA8FE09764C84", size: 55 },
  FeeLeverCranked: { discriminator: "351DDE39D9D38F3F", size: 56 },
  SlotRefFeeAssessed: { discriminator: "C8E9D767FED65DEB", size: 114 },
  WrappedMintCreated: { discriminator: "77A63F91BD7D814F", size: 198 },
  WrapFeeLeversUpdated: { discriminator: "04E1A87835D972EB", size: 123 },
  WrapCreatorRenounced: { discriminator: "60652A9F9FBFCC3F", size: 73 },
  TokensWrapped: { discriminator: "19312690877D668B", size: 184 },
  TokensUnwrapped: { discriminator: "0B6653478DB3C369", size: 154 },
  WrappedFeesHarvestedAndBurned: { discriminator: "2473E5741B2917DD", size: 168 },
  LstCrankHarvested: { discriminator: "67E7AD80E6082358", size: 144 },
  ToroSolBurnedToSink: { discriminator: "31A4AD34BEEC28E0", size: 65 },
  RouterSwapEvent: { discriminator: "5B1F4921B2021F4F", size: 139 },
  ManagedSwapExecuted: { discriminator: "BB0A7630838C4B64", size: 99 },
  ManagedPairBootstrapped: { discriminator: "FC787974AB0650C4", size: 118 },
};

const LABEL = {
  LAUNCH: "Launch Fees",
  WRAP_MINT: "Wrap Mint Fees",
  WRAP_SLOT: "Wrap Slot Reference Fees",
  UNWRAP: "Unwrap Fees",
  LST_TRANSFER: "LST Transfer Fees",
  WRAP_TRANSFER: "Wrap Transfer Fees",
  ROUTER: "Router Fees",
  LAUNCH_BURNED: "Launch Fees Burned",
  WRAP_MINT_HOLDERS: "Wrap Mint Fees To Holders",
  WRAP_SLOT_HOLDERS: "Wrap Slot Reference Fees To Holders",
  WRAP_SLOT_PROTOCOL: "Wrap Slot Reference Fees To Protocol",
  WRAP_SLOT_BURNED: "Wrap Slot Reference Fees Burned",
  LST_SLOT: "LST Stake Slot Reference Fees",
  LST_SLOT_BURNED: "LST Stake Slot Reference Fees Burned",
  UNWRAP_HOLDERS: "Unwrap Fees To Holders",
  LST_BURNED: "LST Transfer Fees Burned",
  LST_LIQUIDITY: "LST Transfer Fees To Liquidity",
  LST_CREATORS: "LST Transfer Fees To Creators",
  LST_KEEPERS: "LST Transfer Fees To Keepers",
  LST_PROTOCOL: "LST Transfer Fees To Protocol",
  WRAP_BURNED: "Wrap Transfer Fees Burned",
  WRAP_LIQUIDITY: "Wrap Transfer Fees To Liquidity",
  WRAP_CREATORS: "Wrap Transfer Fees To Creators",
  WRAP_KEEPERS: "Wrap Transfer Fees To Keepers",
  WRAP_PROTOCOL: "Wrap Transfer Fees To Protocol",
  ROUTER_BURNED: "Router Fees Burned",
  BURN_LAUNCH: "toroSOL Burns From Launch Fees",
  BURN_LST: "toroSOL Burns From LST Cranks",
  BURN_WRAP: "toroSOL Burns From Wrap Cranks",
  BURN_ROUTER: "toroSOL Burns From Router Fees",
  BURN_SLOT: "toroSOL Burns From Slot Reference Fees",
};

// programs/toro-protocol/src/state.rs SINK_SOURCE_*: 1 launch fee, 2 LST crank,
// 3 wrap crank, 5 router fee, 6 slot-reference fee. Tags 0 and 4 are excluded.
const SINK_BURN_LABEL: Record<number, string> = {
  1: LABEL.BURN_LAUNCH,
  2: LABEL.BURN_LST,
  3: LABEL.BURN_WRAP,
  5: LABEL.BURN_ROUTER,
  6: LABEL.BURN_SLOT,
};

type Vault = { unwrapped: string; wrapped: string; protocolBps: number; creatorBps: number; possibleBps: number[] };
type Pair = { asset: string; torosolIsA: boolean; slot: number };
type Row = { kind: string; data?: string; slot?: number; time?: number; tx?: string; line?: number; txnIndex?: number; ixDisc?: string };

const hex = (data: string, offset: number, size: number) => data.slice(offset * 2, (offset + size) * 2);
const u64 = (data: string, offset: number) => {
  const bytes = hex(data, offset, 8);
  let value = 0n;
  for (let i = 7; i >= 0; i--) value = (value << 8n) + BigInt(parseInt(bytes.slice(i * 2, i * 2 + 2), 16));
  return value;
};
const u16 = (data: string, offset: number) => {
  const bytes = hex(data, offset, 2);
  return parseInt(bytes.slice(0, 2), 16) + (parseInt(bytes.slice(2, 4), 16) << 8);
};
const key = (data: string, offset: number) => base58Encode(Buffer.from(hex(data, offset, 32), "hex"));
const harvestCaps = (live: number, creatorBps: number) => {
  const caps = new Set<number>();
  for (let tip = 0; tip <= MAX_WRAP_CRANK_TIP_BPS; tip++) {
    for (const creator of [0, creatorBps]) {
      const cap = MAX_WATERFALL_TOP_CUT_BPS - tip - creator;
      if (cap >= 0) caps.add(Math.min(live, cap));
    }
  }
  return [...caps];
};
const feeCeil = (amount: bigint, bps: number) => (bps === 0 || amount === 0n ? 0n : (amount * BigInt(bps) + 9999n) / 10000n);
// wrap.rs quote_wrap_exact requires escrow_before > 0 once wrapped supply exists.
const quoteWrap = (net: bigint, escrow: bigint, supply: bigint) => {
  if (supply === 0n) return net;
  if (escrow === 0n) return null;
  return (net * supply) / escrow;
};

function reconstructWrapFee(actual: bigint, minted: bigint, escrow: bigint, supply: bigint, slotRef: bigint) {
  const fees = new Set<string>();
  for (let bps = 0; bps <= MAX_PROTOCOL_FEE_BPS; bps++) {
    const fee = feeCeil(actual, bps);
    if (fee < slotRef || fee >= actual) continue;
    if (quoteWrap(actual - fee, escrow, supply) === minted) fees.add(fee.toString());
  }
  return [...fees].map((fee) => BigInt(fee));
}

// Quote uses the pre-transfer escrow. A zero slot-reference fee leaves the whole deposit
// in escrow. A nonzero fee sends floor(slotRef * protocolFeeBps / 10000) out of escrow.
// Searching every protocol bps is not unique, because nearby escrow values can mint the
// same wrapped amount. handle_wrap always prices the cut from the vault cache. That cache
// is the create-time rate, the live protocol fee after a wrap that passed ProtocolConfig,
// or the harvest waterfall cap written back onto the vault.
function reconstructWrap(actual: bigint, minted: bigint, escrowAfter: bigint, supplyAfter: bigint, slotRef: bigint, protocolFeeBps: number[]) {
  const supplyBefore = supplyAfter - minted;
  const hits = new Map<string, { fee: bigint; protocolCut: bigint; bps: number[] }>();
  const candidates = slotRef === 0n ? [0] : [...new Set(protocolFeeBps.filter((bps) => bps >= 0 && bps <= MAX_PROTOCOL_FEE_BPS))];
  for (const bps of candidates) {
    const protocolCut = slotRef === 0n ? 0n : (slotRef * BigInt(bps)) / 10000n;
    const escrowBefore = escrowAfter - actual + protocolCut;
    if (supplyBefore < 0n || escrowBefore < 0n) continue;
    // A candidate that implies an empty escrow while supply remains cannot be the wrap that happened.
    if (supplyBefore > 0n && escrowBefore === 0n) continue;
    const fees = reconstructWrapFee(actual, minted, escrowBefore, supplyBefore, slotRef);
    // One admissible vault rate that fits two fees makes the wrap ambiguous.
    if (fees.length > 1) return null;
    if (fees.length !== 1) continue;
    const key = `${fees[0]}:${protocolCut}`;
    const hit = hits.get(key);
    if (hit) hit.bps.push(bps);
    else hits.set(key, { fee: fees[0], protocolCut, bps: [bps] });
  }
  const uniqueFees = new Set([...hits.values()].map((hit) => hit.fee.toString()));
  if (uniqueFees.size !== 1) return null;
  const fee = BigInt([...uniqueFees][0]);
  const matching = [...hits.values()].filter((hit) => hit.fee === fee);
  const uniqueCuts = new Set(matching.map((hit) => hit.protocolCut.toString()));
  if (uniqueCuts.size !== 1) return null;
  return { fee, protocolCut: matching[0].protocolCut, bps: matching.flatMap((hit) => hit.bps) };
}

// protocol_unwrapped = floor(protocol_fee * escrow_before / supply_before), and
// supply_before = supply_after + burned_wrapped + protocol_fee. The quotient is
// nondecreasing in protocol_fee, so the unique preimage can be found without
// enumerating every raw unit. The search stays inside the harvested remainder.
function harvestProtocolFee(protocolUnwrapped: bigint, escrowBefore: bigint, supplyAfter: bigint, burned: bigint, remainder: bigint) {
  const supplyBase = supplyAfter + burned;
  const quotient = (pf: bigint) => {
    const supplyBefore = supplyBase + pf;
    if (supplyBefore <= 0n) return null;
    return (pf * escrowBefore) / supplyBefore;
  };
  let lo = supplyBase === 0n ? 1n : 0n;
  let hi = remainder;
  if (lo > hi) return null;
  const high = quotient(hi);
  if (high === null || high < protocolUnwrapped) return null;
  while (lo < hi) {
    const mid = (lo + hi) / 2n;
    const midQ = quotient(mid);
    if (midQ !== null && midQ >= protocolUnwrapped) hi = mid;
    else lo = mid + 1n;
  }
  if (quotient(lo) !== protocolUnwrapped) return null;
  const start = supplyBase === 0n ? 1n : 0n;
  if (lo > start && quotient(lo - 1n) === protocolUnwrapped) return null;
  if (lo < remainder && quotient(lo + 1n) === protocolUnwrapped) return null;
  return lo;
}

function lower(row: any) {
  const out: any = {};
  for (const [k, v] of Object.entries(row || {})) out[k.toLowerCase()] = v;
  return out;
}

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailyUserFees = options.createBalances();

  const history = { ...options, startTimestamp: HISTORY_START, endTimestamp: options.endTimestamp };
  const programs = PROGRAMS.map((id) => `'${id}'`).join(", ");
  const rawRows = await queryAllium(`${programEventsSql(PROGRAMS, history)},
  lined_calls AS (
    -- programEventsSql builds log_calls from log_depths and does not project line.
    -- Recompute the same program attribution and per-program call ordinal so each
    -- Program data event maps 1:1 to its invoking instruction (top-level or CPI).
    SELECT txn_id, line, msg,
      LAST_VALUE(invoked) IGNORE NULLS OVER (PARTITION BY txn_id, depth ORDER BY line ROWS UNBOUNDED PRECEDING) AS program,
      LAST_VALUE(IFF(step = 1 AND invoked IN (${programs}), prog_call_no, NULL)) IGNORE NULLS
        OVER (PARTITION BY txn_id, depth ORDER BY line ROWS UNBOUNDED PRECEDING) AS prog_call
    FROM (
      SELECT *,
        SUM(IFF(step = 1 AND invoked IN (${programs}), 1, 0))
          OVER (PARTITION BY txn_id ORDER BY line ROWS UNBOUNDED PRECEDING) AS prog_call_no
      FROM log_depths
    )
  ),
  ix_calls AS (
    -- Number every in-window call to the programs in execution preorder
    -- (top-level instruction before its inner CPIs) to match lined_calls.prog_call.
    SELECT txn_id, program_id, LOWER(SUBSTR(data_hex, 1, 2)) AS disc,
      ROW_NUMBER() OVER (PARTITION BY txn_id ORDER BY instruction_index, inner_instruction_index) AS prog_call
    FROM (
      SELECT txn_id, program_id, instruction_index, -1 AS inner_instruction_index, data_hex
      FROM solana.raw.instructions
      WHERE program_id IN (${programs}) AND ${timeFilter(options)} AND parent_tx_success
      UNION ALL
      SELECT txn_id, program_id, instruction_index, inner_instruction_index, data_hex
      FROM solana.raw.inner_instructions
      WHERE program_id IN (${programs}) AND ${timeFilter(options)} AND parent_tx_success
    )
  ),
  ordered AS (
    SELECT c.txn_id, c.line, c.program, ix.disc AS ix_disc,
      HEX_ENCODE(TRY_BASE64_DECODE_BINARY(SPLIT_PART(c.msg, ' ', 3))) AS data,
      t.block_slot, t.txn_index, DATE_PART('EPOCH_SECOND', t.block_timestamp) AS block_time
    FROM lined_calls c
    JOIN solana.raw.transactions t ON t.txn_id = c.txn_id AND ${timeFilter(history, "t.")}
    LEFT JOIN ix_calls ix ON ix.txn_id = c.txn_id AND ix.prog_call = c.prog_call AND ix.program_id = c.program
    WHERE c.program IN (${programs}) AND STARTSWITH(c.msg, 'Program data: ')
  )
  SELECT 'check' AS kind, checks.cut_txs, checks.cut_tx, checks.indexed,
    NULL AS data, NULL AS slot, NULL AS time, NULL AS tx, NULL AS line, NULL AS txn_index, NULL AS ix_disc
  FROM checks
  UNION ALL
  SELECT 'event', NULL, NULL, NULL, data, block_slot, block_time, txn_id, line, txn_index, ix_disc
  FROM ordered`);

  const rows = rawRows.map(lower);
  const check = rows.find((row: any) => row.kind === "check");
  assertComplete(check, "toro-protocol", options);

  const events: Row[] = rows
    .filter((row: any) => row.kind === "event" && row.data)
    .map((row: any) => ({
      kind: "event",
      data: String(row.data).toUpperCase(),
      slot: Number(row.slot),
      time: Number(row.time),
      tx: String(row.tx),
      line: Number(row.line),
      txnIndex: Number(row.txn_index),
      ixDisc: row.ix_disc ? String(row.ix_disc).toLowerCase() : undefined,
    }))
    .sort((a: Row, b: Row) => (a.slot! - b.slot!) || (a.txnIndex! - b.txnIndex!) || (a.line! - b.line!));

  const known = Object.values(EVENT);
  for (const event of events) {
    const match = known.find((item) => event.data!.startsWith(item.discriminator));
    if (match && event.data!.length !== match.size * 2)
      throw new Error(`toro-protocol: ${match.discriminator} event length ${event.data!.length / 2} does not match ${match.size}`);
  }

  let torosol: string | undefined;
  let protocolBps: number | undefined;
  const vaults = new Map<string, Vault>();
  const pairs = new Map<string, Pair>();
  const windowStart = options.startTimestamp;
  const windowEnd = options.endTimestamp;
  const inWindow = (event: Row) => event.time! >= windowStart && event.time! < windowEnd;

  const add = (balances: any, mint: string, amount: bigint, label: string) => {
    if (amount > 0n) balances.add(mint, amount.toString(), label);
  };

  for (const event of events) {
    const data = event.data!;
    if (data.startsWith(EVENT.ProtocolInitialized.discriminator)) {
      const mint = key(data, 8);
      if (torosol && torosol !== mint) throw new Error(`toro-protocol: toroSOL mint changed from ${torosol} to ${mint}`);
      torosol = mint;
      protocolBps = u16(data, 40);
    } else if (data.startsWith(EVENT.WrappedMintCreated.discriminator)) {
      const createdBps = u16(data, 182);
      vaults.set(key(data, 8), { unwrapped: key(data, 40), wrapped: key(data, 72), protocolBps: createdBps, creatorBps: u16(data, 184), possibleBps: [createdBps] });
    } else if (data.startsWith(EVENT.ManagedPairBootstrapped.discriminator)) {
      pairs.set(key(data, 8), { asset: key(data, 40), torosolIsA: data.slice(105 * 2, 105 * 2 + 2) === "01", slot: event.slot! });
    }
  }
  if (!torosol) throw new Error("toro-protocol: ProtocolInitialized was not found on the named program or its live successor");

  for (const event of events) {
    const data = event.data!;
    if (data.startsWith(EVENT.ProtocolInitialized.discriminator)) {
      protocolBps = u16(data, 40);
    } else if (data.startsWith(EVENT.FeeLeverCranked.discriminator) && parseInt(data.slice(40 * 2, 40 * 2 + 2), 16) === 1) {
      protocolBps = u16(data, 43);
    } else if (data.startsWith(EVENT.WrappedMintCreated.discriminator)) {
      const vault = vaults.get(key(data, 8));
      if (vault) {
        vault.protocolBps = u16(data, 182);
        vault.creatorBps = u16(data, 184);
        vault.possibleBps = [vault.protocolBps];
      }
    } else if (data.startsWith(EVENT.WrapFeeLeversUpdated.discriminator)) {
      const vault = vaults.get(key(data, 8));
      if (vault) vault.creatorBps = u16(data, 110);
    } else if (data.startsWith(EVENT.WrapCreatorRenounced.discriminator)) {
      const vault = vaults.get(key(data, 8));
      if (vault && data.slice(72 * 2, 72 * 2 + 2) === "01") vault.creatorBps = 0;
    } else if (data.startsWith(EVENT.WrappedFeesHarvestedAndBurned.discriminator) && protocolBps !== undefined) {
      const vault = vaults.get(key(data, 8));
      if (vault) vault.possibleBps = [...new Set([...vault.possibleBps, ...harvestCaps(protocolBps, vault.creatorBps)])];
    }

    if (data.startsWith(EVENT.TokensWrapped.discriminator)) {
      const vault = vaults.get(key(data, 8));
      if (!vault) throw new Error(`toro-protocol: wrap ${event.tx} has no WrappedMintCreated vault`);
      const actual = u64(data, 136);
      const minted = u64(data, 144) + u64(data, 152);
      const slotRef = u64(data, 160);
      const escrowAfter = u64(data, 168);
      const supplyAfter = u64(data, 176);
      const candidates = [...vault.possibleBps, protocolBps].filter((bps): bps is number => bps !== undefined);
      const recovered = reconstructWrap(actual, minted, escrowAfter, supplyAfter, slotRef, candidates);
      if (!recovered) throw new Error(`toro-protocol: wrap ${event.tx} mint fee is not uniquely determined by the event`);
      if (slotRef === 0n) {
        if (protocolBps !== undefined) vault.possibleBps = [...new Set([...vault.possibleBps, protocolBps])];
      } else {
        vault.protocolBps = recovered.bps[recovered.bps.length - 1];
        vault.possibleBps = [...new Set(recovered.bps)];
      }
      if (!inWindow(event)) continue;
      const base = recovered.fee - slotRef;
      const protocolCut = recovered.protocolCut;
      const slotHolders = slotRef - protocolCut;
      if (base < 0n || slotHolders < 0n) throw new Error(`toro-protocol: wrap ${event.tx} fee split is inconsistent`);
      add(dailyFees, vault.unwrapped, base, LABEL.WRAP_MINT);
      add(dailyUserFees, vault.unwrapped, base, LABEL.WRAP_MINT);
      add(dailySupplySideRevenue, vault.unwrapped, base, LABEL.WRAP_MINT_HOLDERS);
      add(dailyFees, vault.unwrapped, slotRef, LABEL.WRAP_SLOT);
      add(dailyUserFees, vault.unwrapped, slotRef, LABEL.WRAP_SLOT);
      add(dailySupplySideRevenue, vault.unwrapped, slotHolders, LABEL.WRAP_SLOT_HOLDERS);
      if (protocolCut > 0n && vault.unwrapped !== torosol) {
        add(dailyRevenue, vault.unwrapped, protocolCut, LABEL.WRAP_SLOT_PROTOCOL);
        add(dailyProtocolRevenue, vault.unwrapped, protocolCut, LABEL.WRAP_SLOT_PROTOCOL);
      } else if (protocolCut > 0n) {
        add(dailyRevenue, vault.unwrapped, protocolCut, LABEL.WRAP_SLOT_BURNED);
      }
      // Referrer shares (referrer_wrapped_out @152) are excluded from fees/revenue
      // per methodology guidelines while remaining in minted above for supply accounting.
    }
    if (!inWindow(event)) continue;

    if (data.startsWith(EVENT.TokensUnwrapped.discriminator)) {
      const vault = vaults.get(key(data, 8));
      if (!vault) throw new Error(`toro-protocol: unwrap ${event.tx} has no WrappedMintCreated vault`);
      const retained = u64(data, 128);
      add(dailyFees, vault.unwrapped, retained, LABEL.UNWRAP);
      add(dailyUserFees, vault.unwrapped, retained, LABEL.UNWRAP);
      add(dailySupplySideRevenue, vault.unwrapped, retained, LABEL.UNWRAP_HOLDERS);
    } else if (data.startsWith(EVENT.LstCrankHarvested.discriminator)) {
      const mint = key(data, 8);
      const harvested = u64(data, 72);
      const burned = u64(data, 80);
      const addLiq = u64(data, 88);
      const protocol = u64(data, 96);
      const creator = u64(data, 112);
      const tip = u64(data, 120);
      if (burned + addLiq + protocol + creator + tip !== harvested)
        throw new Error(`toro-protocol: LST harvest ${event.tx} does not add up`);
      add(dailyFees, mint, harvested, LABEL.LST_TRANSFER);
      add(dailyUserFees, mint, harvested, LABEL.LST_TRANSFER);
      add(dailySupplySideRevenue, mint, burned, LABEL.LST_BURNED);
      add(dailySupplySideRevenue, mint, addLiq, LABEL.LST_LIQUIDITY);
      add(dailySupplySideRevenue, mint, creator, LABEL.LST_CREATORS);
      add(dailySupplySideRevenue, mint, tip, LABEL.LST_KEEPERS);
      // Protocol share is withdrawn to SOL and burned to the toroSOL sink.
      add(dailyRevenue, mint, protocol, LABEL.LST_PROTOCOL);
    } else if (data.startsWith(EVENT.WrappedFeesHarvestedAndBurned.discriminator)) {
      const vault = vaults.get(key(data, 8));
      if (!vault) throw new Error(`toro-protocol: wrap harvest ${event.tx} has no WrappedMintCreated vault`);
      const harvested = u64(data, 104);
      const burned = u64(data, 112);
      const protocolUnwrapped = u64(data, 120);
      const tip = u64(data, 136);
      const creator = u64(data, 144);
      const escrowAfter = u64(data, 152);
      const supplyAfter = u64(data, 160);
      const remainder = harvested - burned - tip - creator;
      if (remainder < 0n) throw new Error(`toro-protocol: wrap harvest ${event.tx} split exceeds harvested fees`);
      const pair = [...pairs.values()].find((item) => item.asset === vault.wrapped && item.slot <= event.slot!);
      const escrowBefore = escrowAfter + protocolUnwrapped;
      const protocol = harvestProtocolFee(protocolUnwrapped, escrowBefore, supplyAfter, burned, remainder);
      if (protocol === null) throw new Error(`toro-protocol: wrap harvest ${event.tx} protocol fee is not uniquely determined`);
      const addLiq = remainder - protocol;
      if (!pair && addLiq !== 0n) throw new Error(`toro-protocol: wrap harvest ${event.tx} routed liquidity before its managed pair existed`);
      const mint = vault.wrapped;
      add(dailyFees, mint, harvested, LABEL.WRAP_TRANSFER);
      add(dailyUserFees, mint, harvested, LABEL.WRAP_TRANSFER);
      add(dailySupplySideRevenue, mint, burned, LABEL.WRAP_BURNED);
      add(dailySupplySideRevenue, mint, addLiq, LABEL.WRAP_LIQUIDITY);
      add(dailySupplySideRevenue, mint, creator, LABEL.WRAP_CREATORS);
      add(dailySupplySideRevenue, mint, tip, LABEL.WRAP_KEEPERS);
      add(dailyRevenue, mint, protocol, LABEL.WRAP_PROTOCOL);
      // toroSOL protocol share is burned. Other underlyings are staged in the vault treasury.
      if (vault.unwrapped !== torosol) add(dailyProtocolRevenue, mint, protocol, LABEL.WRAP_PROTOCOL);
    } else if (data.startsWith(EVENT.ToroSolBurnedToSink.discriminator)) {
      const sol = u64(data, 40);
      const burned = u64(data, 48);
      const tag = parseInt(data.slice(64 * 2, 64 * 2 + 2), 16);
      // state.rs SINK_SOURCE_LAUNCH_FEE = 1. Count the user-paid launch asset once.
      if (tag === 1) {
        const mint = sol > 0n ? SOL : torosol;
        const amount = sol > 0n ? sol : burned;
        add(dailyFees, mint, amount, LABEL.LAUNCH);
        add(dailyUserFees, mint, amount, LABEL.LAUNCH);
        add(dailyRevenue, mint, amount, LABEL.LAUNCH_BURNED);
      }
      const burnLabel = SINK_BURN_LABEL[tag];
      if (burnLabel) add(dailyHoldersRevenue, torosol, burned, burnLabel);
    } else if (data.startsWith(EVENT.RouterSwapEvent.discriminator)) {
      const route = parseInt(data.slice(8 * 2, 8 * 2 + 2), 16);
      // Routes 3, 4, 5, and 6 call wrap_internal or unwrap_internal and emit only
      // RouterSwapEvent. That event has no wrap fee, unwrap fee, escrow, or supply.
      // TokensWrapped and TokensUnwrapped are emitted only by the direct wrap and unwrap instructions.
      if (route === 3 || route === 4 || route === 5 || route === 6)
        throw new Error(`toro-protocol: router route ${route} ${event.tx} omitted the wrap or unwrap fee event`);
      const fee = u64(data, 121);
      add(dailyFees, SOL, fee, LABEL.ROUTER);
      add(dailyUserFees, SOL, fee, LABEL.ROUTER);
      add(dailyRevenue, SOL, fee, LABEL.ROUTER_BURNED);
    } else if (data.startsWith(EVENT.ManagedSwapExecuted.discriminator)) {
      const pair = pairs.get(key(data, 8));
      if (!pair) throw new Error(`toro-protocol: managed swap ${event.tx} has no ManagedPairBootstrapped event`);
      const fee = u64(data, 90);
      // liq_manager.rs crank_60_40 adds pending_slot_ref to freshly collected Orca LP fees
      // and takes the protocol sink from that combined total. Crank6040Executed emits the
      // mixed outputs, not the managed-swap input. A nonzero slot-reference fee therefore
      // has no derivable revenue or supply-side split, and counting it in dailyFees alone
      // would break dailyFees = dailyRevenue + dailySupplySideRevenue. Reject the hour
      // rather than invent a split or publish the unknown remainder as zero.
      if (fee > 0n)
        throw new Error(`toro-protocol: managed swap ${event.tx} slot-reference fee split cannot be derived from the crank`);
    } else if (data.startsWith(EVENT.SlotRefFeeAssessed.discriminator)) {
      const fee = u64(data, 82);
      const scope = key(data, 8);
      // lib.rs #[discrim = 9] deposit_sol_with_referral (09), #[discrim = 54]
      // execute_transfer_hook_adapter (36), #[discrim = 55] withdraw_sol_with_ratchet (37).
      // Attribute per call frame so a hook assessment sharing a tx with a stake is skipped
      // without dropping the stake fee or failing the hour.
      if (event.ixDisc === "36") continue;
      if (event.ixDisc !== "09" && event.ixDisc !== "37") {
        throw new Error(`toro-protocol: slot-reference fee ${event.tx} (ix ${event.ixDisc ?? "missing"}) is not from stake, unstake, or transfer hook`);
      }
      const mint = event.ixDisc === "09" ? SOL : scope;
      add(dailyFees, mint, fee, LABEL.LST_SLOT);
      add(dailyUserFees, mint, fee, LABEL.LST_SLOT);
      add(dailyRevenue, mint, fee, LABEL.LST_SLOT_BURNED);
    }
  }

  return { dailyFees, dailyUserFees, dailyRevenue, dailySupplySideRevenue, dailyProtocolRevenue, dailyHoldersRevenue };
};

const methodology = {
  Fees: "Launch fees, wrap mint fees, unwrap fees, Token-2022 transfer fees harvested from launched LSTs and wrapped mints, router fees, and slot-reference fees paid on wraps and on LST stakes and unstakes. Referral shares, Orca LP fees, and flagship toroSOL staking rewards are excluded. A nonzero managed-pair slot-reference fee is rejected, because the later crank mixes that fee with Orca LP fees and the split cannot be derived. Router routes that wrap or unwrap without emitting the wrap fee event are rejected rather than undercounted.",
  UserFees: "Launch fees, wrap mint fees, unwrap fees, harvested Token-2022 transfer fees, router fees, and slot-reference fees paid by users on wraps and on LST stakes and unstakes.",
  Revenue: "Launch fees, router fees, and LST stake and unstake slot-reference fees burned to the toroSOL sink, plus the protocol share of harvested LST and wrap transfer fees, wrap slot-reference protocol cuts withheld from non-toroSOL vaults, and toroSOL wrap slot-reference protocol cuts that are burned.",
  SupplySideRevenue: "Wrap mint fees, unwrap fees, and the holder remainder of wrap slot-reference fees retained for remaining wrapped-token holders, plus harvested transfer fees burned for holders, added to liquidity, or paid to creators and keepers.",
  ProtocolRevenue: "Wrap transfer-fee protocol shares staged in a non-toroSOL vault treasury, and wrap slot-reference protocol cuts transferred to that treasury. LST protocol shares, toroSOL wrap protocol shares, and toroSOL wrap slot-reference cuts are burned and are not protocol revenue.",
  HoldersRevenue: "toroSOL burned from launch fees, LST cranks, wrap cranks, router fees, and slot-reference fees. Direct burns and liquidity-manager burns are excluded.",
};

const breakdownMethodology = {
  Fees: {
    [LABEL.LAUNCH]: "Launch fees paid in SOL or toroSOL when an LST or wrapped mint is created. A SOL payment and the toroSOL later burned from it are counted once.",
    [LABEL.WRAP_MINT]: "Wrap mint fees retained in the vault escrow, recovered from the wrap event and the vault balances implied by that event.",
    [LABEL.WRAP_SLOT]: "Slot-reference fees charged on wraps.",
    [LABEL.UNWRAP]: "Unwrap fees retained in the vault escrow.",
    [LABEL.LST_TRANSFER]: "Token-2022 transfer fees harvested from launched LST mints.",
    [LABEL.WRAP_TRANSFER]: "Token-2022 transfer fees harvested from wrapped mints.",
    [LABEL.ROUTER]: "Router fees charged on swaps routed by the protocol.",
    [LABEL.LST_SLOT]: "Slot-reference fees charged on launched LST stakes and unstakes.",
  },
  UserFees: {
    [LABEL.LAUNCH]: "Paid by the launcher.",
    [LABEL.WRAP_MINT]: "Paid by the user wrapping tokens.",
    [LABEL.WRAP_SLOT]: "Paid by the user wrapping tokens.",
    [LABEL.UNWRAP]: "Paid by the user unwrapping tokens.",
    [LABEL.LST_TRANSFER]: "Paid by users transferring a launched LST.",
    [LABEL.WRAP_TRANSFER]: "Paid by users transferring a wrapped mint.",
    [LABEL.ROUTER]: "Paid by the user whose swap the router executed.",
    [LABEL.LST_SLOT]: "Paid by the user staking or unstaking a launched LST.",
  },
  Revenue: {
    [LABEL.LAUNCH_BURNED]: "Launch fees converted to toroSOL and burned.",
    [LABEL.LST_PROTOCOL]: "Protocol share of harvested LST transfer fees, withdrawn and burned to the toroSOL sink.",
    [LABEL.WRAP_PROTOCOL]: "Protocol share of harvested wrap transfer fees.",
    [LABEL.ROUTER_BURNED]: "Router fees burned to the toroSOL sink.",
    [LABEL.WRAP_SLOT_PROTOCOL]: "Protocol cut of wrap slot-reference fees transferred to the vault treasury.",
    [LABEL.WRAP_SLOT_BURNED]: "Protocol cut of wrap slot-reference fees burned from a toroSOL vault.",
    [LABEL.LST_SLOT_BURNED]: "LST stake and unstake slot-reference fees burned to the toroSOL sink.",
  },
  SupplySideRevenue: {
    [LABEL.WRAP_MINT_HOLDERS]: "Wrap mint fees retained in escrow for remaining wrapped-token holders.",
    [LABEL.WRAP_SLOT_HOLDERS]: "Holder remainder of wrap slot-reference fees retained in escrow for remaining wrapped-token holders.",
    [LABEL.UNWRAP_HOLDERS]: "Unwrap fees retained in escrow for remaining wrapped-token holders.",
    [LABEL.LST_BURNED]: "Harvested LST transfer fees burned to raise LST backing.",
    [LABEL.LST_LIQUIDITY]: "Harvested LST transfer fees routed to managed-pair liquidity.",
    [LABEL.LST_CREATORS]: "Harvested LST transfer fees paid to the launch creator.",
    [LABEL.LST_KEEPERS]: "Harvested LST transfer fees paid to the harvest keeper.",
    [LABEL.WRAP_BURNED]: "Harvested wrap transfer fees burned to raise wrapped-token backing.",
    [LABEL.WRAP_LIQUIDITY]: "Harvested wrap transfer fees routed to managed-pair liquidity.",
    [LABEL.WRAP_CREATORS]: "Harvested wrap transfer fees paid to the wrap creator.",
    [LABEL.WRAP_KEEPERS]: "Harvested wrap transfer fees paid to the harvest keeper.",
  },
  ProtocolRevenue: {
    [LABEL.WRAP_PROTOCOL]: "Protocol share of harvested wrap transfer fees staged in a non-toroSOL vault treasury.",
    [LABEL.WRAP_SLOT_PROTOCOL]: "Protocol cut of wrap slot-reference fees transferred to the vault treasury.",
  },
  HoldersRevenue: {
    [LABEL.BURN_LAUNCH]: "toroSOL burned from launch fees.",
    [LABEL.BURN_LST]: "toroSOL burned from the protocol share of LST harvests.",
    [LABEL.BURN_WRAP]: "toroSOL burned from wrap protocol fees.",
    [LABEL.BURN_ROUTER]: "toroSOL burned from router fees.",
    [LABEL.BURN_SLOT]: "toroSOL burned from slot-reference fees.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.SOLANA],
  start: "2026-12-01",
  dependencies: [Dependencies.ALLIUM],
  methodology,
  breakdownMethodology,
};

export default adapter;
