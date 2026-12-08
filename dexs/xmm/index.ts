import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { queryAllium } from "../../helpers/allium";
import { addOneToken, isCoreAsset } from "../../helpers/prices";
import { base58Encode } from "../../helpers/solana";
import { assertComplete, programEventsSql, u64, u8 } from "../../helpers/alliumSolanaEvents";

const XMM_PROGRAM = "xmm9LkUX7yWLoMNEpeGwxtVF8BZjJsNUih5bqx1in1Z"; // program and event layouts: https://xmm.carbium.sh/xmm.json

// discriminator = sha256("event:<name>")[..8]; sizes in hex chars
// XmmSwap: user @40 | input_mint @72 | input_amount u64 @104 | output_mint @112 | output_amount u64 @144
// XmmSwapBatch: user @40 | mint_0 @72 | mint_1 @104 | fill count u32 @136 | 17-byte fills from @140 (mint_0_in u8 | input_amount u64 | output_amount u64)
const EVENT = {
  XmmSwap: { discriminator: "891DA89AE7981F72", size: 2 * 152 },
  XmmSwapBatch: { discriminator: "AEDBFEC5335F884B", head: 2 * 140, fill: 2 * 17 },
};

// wallets above this many fills a day cycle one pool with no net position; real traders made at most 5 a day
const MAX_DAILY_FILLS_PER_TRADER = 50;

// fill count below 256 and event length matching it
const validBatch = (column: string) => `STARTSWITH(${column}, '${EVENT.XmmSwapBatch.discriminator}') AND SUBSTR(${column}, 275, 6) = '000000'
  AND LENGTH(${column}) = ${EVENT.XmmSwapBatch.head} + ${EVENT.XmmSwapBatch.fill} * TRY_TO_NUMBER(${u8(column, 136)}, 'XX')`;

const mint = (hex: string) => base58Encode(Buffer.from(hex, "hex"));

const fetch = async (options: FetchOptions) => {
  const { XmmSwap, XmmSwapBatch } = EVENT;
  const rows = await queryAllium(`${programEventsSql(XMM_PROGRAM, options)},
  swaps AS (
    SELECT SUBSTR(data, 81, 64) AS trader, SUBSTR(data, 145, 64) AS mint_in, SUBSTR(data, 225, 64) AS mint_out,
      ${u64("data", 104)} AS amount_in, ${u64("data", 144)} AS amount_out
    FROM program_events
    WHERE STARTSWITH(data, '${XmmSwap.discriminator}') AND LENGTH(data) = ${XmmSwap.size}
  ),
  batches AS (
    SELECT data FROM program_events WHERE ${validBatch("data")}
  ),
  batch_fills AS (
    SELECT SUBSTR(e.data, ${XmmSwapBatch.head + 1} + ${XmmSwapBatch.fill} * f.value::INT, ${XmmSwapBatch.fill}) AS fill_hex,
      SUBSTR(e.data, 81, 64) AS trader,
      ${u8("fill_hex", 0)} = '01' AS mint_0_in,
      IFF(mint_0_in, SUBSTR(e.data, 145, 64), SUBSTR(e.data, 209, 64)) AS mint_in,
      IFF(mint_0_in, SUBSTR(e.data, 209, 64), SUBSTR(e.data, 145, 64)) AS mint_out,
      ${u64("fill_hex", 1)} AS amount_in, ${u64("fill_hex", 9)} AS amount_out
    FROM batches e, LATERAL FLATTEN(input => ARRAY_GENERATE_RANGE(0, TRY_TO_NUMBER(${u8("e.data", 136)}, 'XX'))) f
  ),
  fills AS (
    SELECT trader, mint_in, mint_out, amount_in, amount_out FROM swaps
    UNION ALL
    SELECT trader, mint_in, mint_out, amount_in, amount_out FROM batch_fills
  ),
  totals AS (
    SELECT mint_in, mint_out, SUM(amount_in)::VARCHAR AS amount_in, SUM(amount_out)::VARCHAR AS amount_out
    FROM fills
    WHERE trader NOT IN (SELECT trader FROM fills GROUP BY trader HAVING COUNT(*) > ${MAX_DAILY_FILLS_PER_TRADER})
    GROUP BY 1, 2
  ),
  checked AS (
    SELECT checks.*,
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
  assertComplete(row, "xmm", options);
  if (Number(row.misread_events) > 0)
    throw new Error(`xmm: ${row.misread_events} swap events have a layout the adapter does not decode`);

  const dailyVolume = options.createBalances();
  for (const { mint_in, mint_out, amount_in, amount_out } of rows) {
    if (!mint_in) continue; // no swap in the window
    const tokenIn = mint(mint_in), tokenOut = mint(mint_out);
    if (!isCoreAsset(CHAIN.SOLANA, tokenIn) && !isCoreAsset(CHAIN.SOLANA, tokenOut)) continue;
    addOneToken({ balances: dailyVolume, token0: tokenIn, amount0: amount_in, token1: tokenOut, amount1: amount_out });
  }

  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  // the wash rule counts each trader's fills over the whole day
  pullHourly: false,
  fetch,
  chains: [CHAIN.SOLANA],
  start: "2026-11-04",
  dependencies: [Dependencies.ALLIUM],
  isExpensiveAdapter: true,
  methodology: {
    Volume:
      "Swaps on xMM pools on Solana, including swaps routed through aggregators. " +
      "Each swap counts once, on the side of the more established token (SOL, USDC, USDT and the like), at the amount the trader paid including the fee when that token is the input; pairs with no established token are not counted. " +
      "Excludes wash trading by wallets that swap back and forth on one pool all day. " +
      "Swaps in the pool type that emitted no swap event before the 2026-12-01 program upgrade are not counted before that date.",
  },
};

export default adapter;
