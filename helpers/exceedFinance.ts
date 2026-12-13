import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { queryAllium } from "./allium";
import { u64 } from "./alliumSolanaEvents";
import { CHAIN } from "./chains";
import { base58Encode, solanaRpc } from "./solana";

const PROGRAM = "par1tyqusak2f2DXg9RHv78SVHNWXkJLSbtJZQSuWjV";
// Anchor discriminators, sha256("global:<name>")[0..8] and sha256("event:<name>")[0..8]
const CREATE_PAIR = "9cbe7e97a33ec0dc";
const UPDATE_PAIR_YIELD = "6a84939e3628da10";
const EXECUTE_WITHDRAW = "ff5d0f8dbb5ef6a2";
const EXECUTE_WITHDRAW_EVENT = "F205A8FB1242C441";
const RATE_SCALE = 1e12;

const LABELS = {
  interest: "Note Interest",
  interestToHolders: "Note Interest To Holders",
  redemptionFees: "Redemption Fees",
  redemptionFeesToIssuer: "Redemption Fees To Exceed",
};

type Schedule = { lastTimestamp: number; lastRate: number; intervalRate: number };

async function readMints(pair: string) {
  const res = await solanaRpc("getAccountInfo", [pair, { encoding: "base64" }]);
  if (res?.value?.owner !== PROGRAM) throw new Error(`exceed-finance: pair ${pair} not found`);
  const data = Buffer.from(res.value.data[0], "base64");
  return { baseMint: base58Encode(data.subarray(10, 42)), noteMint: base58Encode(data.subarray(43, 75)) };
}

// the program compounds per full interval and accrues linearly within the current one
function rateAt(schedule: Schedule, secondsPerInterval: number, timestamp: number) {
  const elapsed = Math.max(0, timestamp - schedule.lastTimestamp);
  const growth = schedule.intervalRate ** Math.floor(elapsed / secondsPerInterval)
    + ((schedule.intervalRate - 1) * (elapsed % secondsPerInterval)) / secondsPerInterval;
  return schedule.lastRate * growth;
}

// create_pair args: symbol, interval rate (u64), seconds per interval (i32), initial exchange rate (u64);
// each update_pair_yield sets a new interval rate from the rate reached so far
function rateSchedule(rows: any[]) {
  const create = Buffer.from(rows.find((r) => r.kind === "create").data, "hex");
  const args = 12 + create.readUInt32LE(8);
  const secondsPerInterval = create.readInt32LE(args + 8);
  const schedules: Schedule[] = [{
    lastTimestamp: Number(rows.find((r) => r.kind === "create").ts),
    lastRate: Number(create.readBigUInt64LE(args + 12)) / RATE_SCALE,
    intervalRate: Number(create.readBigUInt64LE(args)) / RATE_SCALE,
  }];
  for (const update of rows.filter((r) => r.kind === "yield")) {
    const previous = schedules[schedules.length - 1];
    const timestamp = Number(update.ts);
    schedules.push({
      lastTimestamp: timestamp,
      lastRate: rateAt(previous, secondsPerInterval, timestamp),
      intervalRate: Number(Buffer.from(update.data, "hex").readBigUInt64LE(8)) / RATE_SCALE,
    });
  }
  return (timestamp: number) => rateAt(schedules.filter((s) => s.lastTimestamp <= timestamp).pop() ?? schedules[0], secondsPerInterval, timestamp);
}

function noteSql(pair: string, noteMint: string, start: string, options: FetchOptions) {
  const from = `TO_TIMESTAMP_NTZ(${options.startTimestamp})`;
  const to = `TO_TIMESTAMP_NTZ(${options.endTimestamp})`;
  return `
  WITH note_moves AS (
    -- notes entering or leaving accounts other than the pair's vault (mints have no sender, burns no receiver)
    SELECT block_timestamp,
      IFF(to_address <> '${pair}', raw_amount_str::NUMBER(38, 0), 0) - IFF(from_address <> '${pair}', raw_amount_str::NUMBER(38, 0), 0) AS delta
    FROM solana.assets.transfers
    WHERE mint = '${noteMint}' AND block_timestamp >= '${start}' AND block_timestamp < ${to}
  ),
  window_redemptions AS (
    SELECT DISTINCT txn_id FROM solana.raw.instructions
    WHERE program_id = '${PROGRAM}' AND data_hex_first16 = '${EXECUTE_WITHDRAW}' AND parent_tx_success
      AND ARRAY_CONTAINS('${pair}'::VARIANT, accounts) AND block_timestamp >= ${from} AND block_timestamp < ${to}
  ),
  redemption_events AS (
    SELECT HEX_ENCODE(TRY_BASE64_DECODE_BINARY(SPLIT_PART(l.value::STRING, ' ', 3))) AS data
    FROM solana.raw.transactions t
    JOIN window_redemptions w ON w.txn_id = t.txn_id,
    LATERAL FLATTEN(input => t.log_messages) l
    WHERE t.block_timestamp >= ${from} AND t.block_timestamp < ${to} AND STARTSWITH(l.value::STRING, 'Program data: ')
  )
  SELECT 'indexed' AS kind, NULL AS ts, NULL AS data,
    IFF(EXISTS (SELECT 1 FROM solana.assets.transfers
      WHERE block_timestamp >= ${to} AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp + 900})), '1', '0') AS a, NULL AS b, NULL AS c
  UNION ALL
  SELECT IFF(data_hex_first16 = '${CREATE_PAIR}', 'create', 'yield'), DATE_PART(epoch_second, block_timestamp), data_hex, NULL, NULL, NULL
  FROM solana.raw.instructions
  WHERE program_id = '${PROGRAM}' AND data_hex_first16 IN ('${CREATE_PAIR}', '${UPDATE_PAIR_YIELD}') AND parent_tx_success
    AND ARRAY_CONTAINS('${pair}'::VARIANT, accounts) AND block_timestamp >= '${start}' AND block_timestamp < ${to}
  UNION ALL
  SELECT 'opening', NULL, NULL, COALESCE(SUM(delta), 0)::VARCHAR, NULL, NULL FROM note_moves WHERE block_timestamp < ${from}
  UNION ALL
  SELECT 'move', DATE_PART(epoch_second, block_timestamp), NULL, delta::VARCHAR, NULL, NULL
  FROM note_moves WHERE block_timestamp >= ${from} AND delta <> 0
  UNION ALL
  -- ExecuteWithdrawEvent: fee notes, burned notes, base paid (u64 each)
  SELECT 'redemption', NULL, NULL, ${u64("data", 8)}::VARCHAR, ${u64("data", 16)}::VARCHAR, ${u64("data", 24)}::VARCHAR
  FROM redemption_events WHERE STARTSWITH(data, '${EXECUTE_WITHDRAW_EVENT}')
  ORDER BY kind, ts
  `;
}

async function fetchNote(options: FetchOptions, pair: string, start: string) {
  const { baseMint, noteMint } = await readMints(pair);
  const rows = await queryAllium(noteSql(pair, noteMint, start, options));
  if (rows.find((r: any) => r.kind === "indexed")?.a !== "1")
    throw new Error(`exceed-finance: Allium has not indexed Solana past ${new Date(options.endTimestamp * 1e3).toISOString()} yet`);
  const rate = rateSchedule(rows);

  let notes = Number(rows.find((r: any) => r.kind === "opening").a);
  let last = options.startTimestamp;
  let interest = 0;
  for (const move of rows.filter((r: any) => r.kind === "move")) {
    interest += notes * (rate(Number(move.ts)) - rate(last));
    notes += Number(move.a);
    last = Number(move.ts);
  }
  interest += notes * (rate(options.endTimestamp) - rate(last));

  // fee notes valued at the redemption rate (base paid / notes burned)
  const redemptionFees = rows.filter((r: any) => r.kind === "redemption").reduce((sum: number, r: any) => sum + (Number(r.a) * Number(r.c)) / Number(r.b), 0);

  const dailyFees = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const dailyRevenue = options.createBalances();
  dailyFees.add(baseMint, interest, LABELS.interest);
  dailySupplySideRevenue.add(baseMint, interest, LABELS.interestToHolders);
  dailyFees.add(baseMint, redemptionFees, LABELS.redemptionFees);
  dailyRevenue.add(baseMint, redemptionFees, LABELS.redemptionFeesToIssuer);
  return { dailyFees, dailySupplySideRevenue, dailyRevenue, dailyProtocolRevenue: dailyRevenue.clone() };
}

export function exceedNoteAdapter({ pair, note, start }: { pair: string; note: string; start: string }): SimpleAdapter {
  return {
    // Allium indexes Solana up to an hour behind the chain, so hourly runs would fail the indexing check
    version: 1,
    chains: [CHAIN.SOLANA],
    start,
    dependencies: [Dependencies.ALLIUM],
    isExpensiveAdapter: true,
    fetch: (options: FetchOptions) => fetchNote(options, pair, start),
    methodology: {
      Fees: `Interest credited to ${note} holders at the note's on-chain rate, plus the redemption fee kept on each paid redemption. Exceed's portfolio income above the note rate is earned off-chain and is not included.`,
      SupplySideRevenue: `Interest credited to ${note} holders at the note's on-chain rate.`,
      Revenue: `The redemption fee Exceed keeps on each paid ${note} redemption. Exceed's net spread over the note rate is off-chain and not included.`,
      ProtocolRevenue: `The redemption fee Exceed keeps on each paid ${note} redemption.`,
    },
    breakdownMethodology: {
      Fees: {
        [LABELS.interest]: `Interest accrued on ${note} held outside the pair vault, including notes queued for redemption until they are burned, at the rate schedule set on-chain by the pair's yield updates.`,
        [LABELS.redemptionFees]: `Fee notes the program withholds from each paid ${note} redemption, valued at the redemption rate.`,
      },
      SupplySideRevenue: {
        [LABELS.interestToHolders]: `Interest accrued to ${note} holders at the note's on-chain rate.`,
      },
      Revenue: {
        [LABELS.redemptionFeesToIssuer]: `Redemption fee notes the program withholds for Exceed.`,
      },
      ProtocolRevenue: {
        [LABELS.redemptionFeesToIssuer]: `Redemption fee notes the program withholds for Exceed.`,
      },
    },
  };
}
