// xMM: Carbium's AMM on Solana. Site https://xmm.carbium.sh, docs https://xmm.carbium.sh/docs,
// pool list https://xmm.carbium.sh/api/v1/pools.
// IDL with both swap events: https://xmm.carbium.sh/xmm.json (also published on chain for the program).
//
// Every swap writes one event with sol_log_data ("Program data:"). The events are read from the transactions'
// log messages on Allium (helpers/alliumSolanaEvents.ts), which keeps only lines written by the xMM program itself.
// - XmmSwap, 152 bytes, one swap: pool @8 | user @40 | input_mint @72 | input_amount u64 @104 | output_mint @112 |
//   output_amount u64 @144. Sample: 2MdbuMMmgwzrk4v1p5KQt7JZXe4WSUaYNR8C5sNt6N1mej6cdJr4HDxdPHcwTExEyNfkeBS34iKZyRzfAvHaGGfZ
// - XmmSwapBatch, 140 + 17 * fills bytes, several fills on one pool in one instruction: pool @8 | user @40 |
//   mint_0 @72 | mint_1 @104 | fills u32 @136 | from @140 one fill each: mint_0_in u8 | input_amount u64 | output_amount u64.
//   Sample: 3ehn1Qhe7tWE9hyHTT4EbsnVKVcfUSV3TpxEJqmhg1QmT19sA9324fMP6diHvs2xf3RMGaSErqX5KpgYzu98iSAV
// input_amount is what the trader paid, fee included, so volume is gross of fees.
import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { queryAllium } from "../../helpers/allium";
import { addOneToken, isCoreAsset } from "../../helpers/prices";
import { base58Encode } from "../../helpers/solana";
import { programEventsSql, u64, u8 } from "../../helpers/alliumSolanaEvents";

const XMM_PROGRAM = "xmm9LkUX7yWLoMNEpeGwxtVF8BZjJsNUih5bqx1in1Z"; // https://solscan.io/account/xmm9LkUX7yWLoMNEpeGwxtVF8BZjJsNUih5bqx1in1Z

// sha256("event:<name>")[..8], as Allium's HEX_ENCODE writes it
const EVENT = {
  XmmSwap: { discriminator: "891DA89AE7981F72", size: 2 * 152 },
  XmmSwapBatch: { discriminator: "AEDBFEC5335F884B", head: 2 * 140, fill: 2 * 17 },
};

// a batch event whose length matches its fill count (u32 LE, at most 31 fills)
const validBatch = (column: string) => `STARTSWITH(${column}, '${EVENT.XmmSwapBatch.discriminator}') AND SUBSTR(${column}, 275, 6) = '000000'
  AND LENGTH(${column}) = ${EVENT.XmmSwapBatch.head} + ${EVENT.XmmSwapBatch.fill} * TRY_TO_NUMBER(${u8(column, 136)}, 'XX')`;

const mint = (hex: string) => base58Encode(Buffer.from(hex, "hex"));

const fetch = async (options: FetchOptions) => {
  const { XmmSwap, XmmSwapBatch } = EVENT;
  const rows = await queryAllium(`${programEventsSql(XMM_PROGRAM, options)},
  swaps AS (
    SELECT SUBSTR(data, 145, 64) AS mint_in, SUBSTR(data, 225, 64) AS mint_out,
      ${u64("data", 104)} AS amount_in, ${u64("data", 144)} AS amount_out
    FROM program_events
    WHERE STARTSWITH(data, '${XmmSwap.discriminator}') AND LENGTH(data) = ${XmmSwap.size}
  ),
  batches AS (
    -- batch events only, checked, before each is expanded into its fills
    SELECT data FROM program_events WHERE ${validBatch("data")}
  ),
  batch_fills AS (
    SELECT SUBSTR(e.data, ${XmmSwapBatch.head + 1} + ${XmmSwapBatch.fill} * f.value::INT, ${XmmSwapBatch.fill}) AS fill_hex,
      ${u8("fill_hex", 0)} = '01' AS mint_0_in,
      IFF(mint_0_in, SUBSTR(e.data, 145, 64), SUBSTR(e.data, 209, 64)) AS mint_in,
      IFF(mint_0_in, SUBSTR(e.data, 209, 64), SUBSTR(e.data, 145, 64)) AS mint_out,
      ${u64("fill_hex", 1)} AS amount_in, ${u64("fill_hex", 9)} AS amount_out
    FROM batches e, LATERAL FLATTEN(input => ARRAY_GENERATE_RANGE(0, TRY_TO_NUMBER(${u8("e.data", 136)}, 'XX'))) f
  ),
  totals AS (
    SELECT mint_in, mint_out, SUM(amount_in)::VARCHAR AS amount_in, SUM(amount_out)::VARCHAR AS amount_out
    FROM (
      SELECT mint_in, mint_out, amount_in, amount_out FROM swaps
      UNION ALL
      SELECT mint_in, mint_out, amount_in, amount_out FROM batch_fills
    ) x
    GROUP BY 1, 2
  ),
  xmm_frames AS (
    -- each call of the program in a transaction whose logs were cut: opened, returned, wrote an event
    SELECT txn_id, calls, frame, COUNT_IF(step = 1) AS opened, COUNT_IF(step = -1) AS returned, COUNT_IF(STARTSWITH(msg, 'Program data: ')) AS events
    FROM log_calls
    WHERE truncated_at IS NOT NULL AND program = '${XMM_PROGRAM}'
    GROUP BY txn_id, calls, frame
  ),
  lost AS (
    -- The network keeps about 10 kB of logs per transaction. Every transaction whose logs were cut is checked, also one cut
    -- before the program's first line. A swap is lost when a call of the program never opened before the cut, or opened,
    -- never returned and wrote no event. A batch writes its event before its transfers, so a long batch whose own
    -- transfer lines run past the limit is still read in full.
    SELECT c.txn_id
    FROM (SELECT DISTINCT txn_id, calls FROM log_calls WHERE truncated_at IS NOT NULL) c
    LEFT JOIN xmm_frames f ON f.txn_id = c.txn_id
    GROUP BY c.txn_id, c.calls
    HAVING COALESCE(SUM(f.opened), 0) < c.calls OR COUNT_IF(f.opened > 0 AND f.returned = 0 AND f.events = 0) > 0
  ),
  checked AS (
    SELECT checks.indexed,
      (SELECT COUNT(*) FROM lost) AS lost_txs,
      (SELECT MIN(txn_id) FROM lost) AS lost_tx,
      -- a known event with a layout the adapter does not read (an event the program adds later is not counted, not refused)
      (SELECT COUNT(*) FROM program_events
        WHERE (STARTSWITH(data, '${XmmSwap.discriminator}') AND LENGTH(data) != ${XmmSwap.size})
          OR (STARTSWITH(data, '${XmmSwapBatch.discriminator}') AND NOT (${validBatch("data")}))
      ) AS misread_events
    FROM checks
  )
  SELECT checked.*, totals.*
  FROM checked
  LEFT JOIN totals ON TRUE`);

  const [row] = rows;
  if (!row) throw new Error("xmm: empty Allium response");
  if (!row.indexed)
    throw new Error(`xmm: Allium has not indexed Solana past ${new Date(options.endTimestamp * 1e3).toISOString()} yet`);
  if (Number(row.lost_txs) > 0)
    throw new Error(`xmm: the logs of ${row.lost_tx} (and ${Number(row.lost_txs) - 1} other transactions) were cut before a swap event was written`);
  if (Number(row.misread_events) > 0)
    throw new Error(`xmm: ${row.misread_events} program events have a layout the adapter does not decode`);

  const dailyVolume = options.createBalances();
  for (const { mint_in, mint_out, amount_in, amount_out } of rows) {
    if (!mint_in) continue; // the window had no swap
    const tokenIn = mint(mint_in), tokenOut = mint(mint_out);
    if (!isCoreAsset(CHAIN.SOLANA, tokenIn) && !isCoreAsset(CHAIN.SOLANA, tokenOut)) continue; // a pair with no established token is not priced
    addOneToken({ balances: dailyVolume, token0: tokenIn, amount0: amount_in, token1: tokenOut, amount1: amount_out });
  }

  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.SOLANA],
  dependencies: [Dependencies.ALLIUM],
  isExpensiveAdapter: true,
  methodology: {
    Volume:
      "Swaps on xMM pools on Solana, including swaps routed through aggregators, read from the swap event the xMM program writes for every fill. " +
      "Each fill counts once, on the side of the more established token (SOL, USDC, USDT and the like), at what the trader paid with the fee included when that is the input; a pair with no established token is not counted. " +
      "One pool type wrote no swap event before the program upgrade of 2026-12-01, so its swaps before that upgrade are not counted.",
  },
};

export default adapter;
