// Pascal (https://pascal.trade) prediction markets: every fill, market listing and withdrawal is an instruction of its
// Solana program. Decoding: https://docs.pascal.trade/#reading-onchain-data, layouts in the program's on-chain IDL
// (https://explorer.solana.com/address/3vCgc3aL1D6acmtiqtUgRSRDhep4PnVgs4jk86dGpg7j/idl).
export const PASCAL_PROGRAM_ID = '3vCgc3aL1D6acmtiqtUgRSRDhep4PnVgs4jk86dGpg7j'

// Instruction indexes; instruction data starts with the index as a little-endian u64.
export const IX = {
  accumulateTrade: 2, // before 2026-07-07
  accumulateListMarket: 4,
  accumulateSignedWithdrawal: 9,
  accumulateTradeV2: 15,
}

// Dune SQL readers for little-endian fields of an instruction's `data`, at 0-indexed byte offsets as in the IDL.
export const u64 = (offset: number) => `bytearray_to_bigint(bytearray_reverse(bytearray_substring(data, ${offset + 1}, 8)))`
export const u32 = (offset: number) => `bytearray_to_integer(bytearray_reverse(bytearray_substring(data, ${offset + 1}, 4)))`
export const bytes = (offset: number, length: number) => `bytearray_substring(data, ${offset + 1}, ${length})`
export const isIx = (ix: number) => `${bytes(0, 8)} = 0x${ix.toString(16).padStart(2, '0')}00000000000000`

// Successful calls of the Pascal program; append the instruction and time filters.
export const pascalIxCalls = `
    FROM solana.instruction_calls
    WHERE executing_account = '${PASCAL_PROGRAM_ID}'
      AND tx_success = true`

// Program deployment; listings are read from here because an old listing can still trade.
export const PASCAL_DEPLOY_DATE = '2026-05-26'

// Private beta launch; on-chain fills before this day were internal pre-launch testing.
export const PASCAL_START_DATE = '2026-06-22'

// All successful program instructions in the window. Buffer flushes and no-ops run around the clock (~2,000 per day),
// so 0 means Dune has not indexed the window: throw instead of storing a $0 day.
export const pascalActivityCte = `
  activity AS (
    SELECT count(*) AS program_ixs
    ${pascalIxCalls}
      AND TIME_RANGE
  )`

export function assertPascalActivity(programIxs: number | string | null | undefined, dateString: string) {
  if (!(Number(programIxs) > 0)) throw new Error(`pascal: no Pascal program instructions indexed on Dune for ${dateString}`)
}

// A builder fee rate applies only when the order names a builder (non-zero builderPubkey).
const builderRate = (pubkeyOffset: number, rateOffset: number) =>
  `IF(${bytes(pubkeyOffset, 32)} = 0x${'00'.repeat(32)}, 0, ${u32(rateOffset)})`

// One row per fill: accumulateTrade (664 bytes) / accumulateTradeV2 (672 bytes). chainSeq is unique, since the
// program rejects a repeat, so successful calls need no de-duplication.
export const pascalFillsCte = `
  trades AS (
    SELECT
      ${u64(600)} AS chain_seq, -- chainSeq
      ${u64(608)} AS size, -- filledSize (contracts)
      ${u64(328)} AS price, -- makerOrder.body.price (1e6 = $1)
      ${u32(648)} AS market_index, -- marketIndex
      ${bytes(160, 32)} AS symbol, -- takerOrder.body.symbol
      ${u32(660)} AS discount_share, -- takerReferralDiscountShare
      ${builderRate(128, 192)} AS taker_builder_rate, -- takerOrder.body.builderPubkey / builderFeeRate
      ${builderRate(360, 424)} AS maker_builder_rate, -- makerOrder.body.builderPubkey / builderFeeRate
      IF(${isIx(IX.accumulateTradeV2)}, ${u32(668)}, 0) AS reward_share -- referralRewardShare (V2 only)
    ${pascalIxCalls}
      AND ((${isIx(IX.accumulateTrade)} AND bytearray_length(data) = 664) OR (${isIx(IX.accumulateTradeV2)} AND bytearray_length(data) = 672))
      AND TIME_RANGE
  )`

// size x price x (1 - price) x rate, the shape of taker and builder fees, in micro-USD (truncated, as the program does).
export const pxFee = (rate: string) =>
  `CAST(CAST(t.size AS UINT256) * CAST(t.price AS UINT256) * CAST(1000000 - t.price AS UINT256) * CAST(${rate} AS UINT256) / CAST(1000000000000 AS UINT256) AS BIGINT)`
