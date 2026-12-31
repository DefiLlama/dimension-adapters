// HadronFi: Programmable Prop AMM on Solana (https://hadron.fi, docs: https://docs.hadron.fi)
//
// Programs (one protocol, redeployed in June 2026 with the same swap instruction layout):
//   HADRoNbLovyqhCsocfYQYB7QdfCAAinN9HTePvBCVDQ8  current program (June 2026 onwards)
//   Q72w4coozA552keKDdeeh2EyQw32qfMFsHPu6cbatom  first deployment (Feb-Jun 2026)
//
// SwapExactIn is instruction tag 0x03 (first data byte). Its accounts (0-based) include:
//   8 user source, 9 vault source, 10 vault dest, 11 user dest, 13 protocol-fee recipient ATA.
// A swap makes up to three token-program CPIs, in this order:
//   1. protocol fee: user source -> fee recipient ATA (only when the fee is > 0)
//   2. input:        user source -> vault source
//   3. output:       vault dest  -> user dest
// So the trade legs are matched by account, not by "next inner instruction" (which would pick up
// the fee transfer). Each leg is looked for only between the swap and the next HadronFi
// instruction in the same outer instruction, so two swaps on one pool in one route never share a
// transfer.
// Volume is gross of the protocol fee: the input side uses the instruction's amount_in (data bytes
// 2..9, u64 LE), which equals the input transfer plus the fee transfer; the matched input transfer
// only supplies the input mint.

import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { queryDuneSql } from "../../helpers/dune";
import { assertDuneSolanaIndexed } from "../../helpers/duneSolanaDex";
import { addOneToken } from "../../helpers/prices";

const PROGRAM_IDS = [
  "HADRoNbLovyqhCsocfYQYB7QdfCAAinN9HTePvBCVDQ8",
  "Q72w4coozA552keKDdeeh2EyQw32qfMFsHPu6cbatom",
];

const fetch = async (options: FetchOptions) => {
  assertDuneSolanaIndexed(options);

  const query = `
    WITH hadron_ixs AS (
      SELECT
        tx_id,
        outer_instruction_index,
        COALESCE(inner_instruction_index, 0) AS ix_inner,
        bytearray_substring(data, 1, 1) AS tag,
        data,
        account_arguments
      FROM solana.instruction_calls
      WHERE executing_account IN (${PROGRAM_IDS.map((p) => `'${p}'`).join(", ")})
        AND tx_success = true
        AND TIME_RANGE
    ),
    swaps AS (
      SELECT
        tx_id,
        outer_instruction_index,
        ix_inner,
        COALESCE(
          LEAD(ix_inner) OVER (PARTITION BY tx_id, outer_instruction_index ORDER BY ix_inner),
          1000000
        ) AS next_ix_inner,
        account_arguments[9] AS user_source,
        account_arguments[10] AS vault_source,
        account_arguments[11] AS vault_dest,
        account_arguments[12] AS user_dest,
        -- gross amount the trader put in (u64 LE at data bytes 2..9), before the protocol fee;
        -- the vault receives this minus the fee, which goes to the fee recipient first
        IF(tag = 0x03, CAST(bytearray_to_uint256(bytearray_reverse(bytearray_substring(data, 3, 8))) AS DOUBLE)) AS amount_in_gross,
        tag
      FROM hadron_ixs
    ),
    transfers AS (
      SELECT
        tx_id,
        outer_instruction_index,
        COALESCE(inner_instruction_index, 0) AS ix_inner,
        from_token_account,
        to_token_account,
        token_mint_address,
        amount
      FROM tokens_solana.transfers
      WHERE TIME_RANGE
    ),
    legs AS (
      SELECT
        s.tx_id,
        s.outer_instruction_index,
        s.ix_inner AS swap_ix,
        IF(t.to_token_account = s.vault_source, 'in', 'out') AS leg,
        t.token_mint_address AS mint,
        IF(t.to_token_account = s.vault_source, s.amount_in_gross, CAST(t.amount AS DOUBLE)) AS amount,
        ROW_NUMBER() OVER (
          PARTITION BY s.tx_id, s.outer_instruction_index, s.ix_inner,
                       IF(t.to_token_account = s.vault_source, 'in', 'out')
          ORDER BY t.ix_inner
        ) AS rn
      FROM swaps s
      JOIN transfers t
        ON t.tx_id = s.tx_id
        AND t.outer_instruction_index = s.outer_instruction_index
        AND t.ix_inner > s.ix_inner
        AND t.ix_inner < s.next_ix_inner
        AND (
          (t.from_token_account = s.user_source AND t.to_token_account = s.vault_source)
          OR (t.from_token_account = s.vault_dest AND t.to_token_account = s.user_dest)
        )
      WHERE s.tag = 0x03
    ),
    per_swap AS (
      SELECT
        MAX(IF(leg = 'in', mint)) AS mint_in,
        MAX(IF(leg = 'in', amount)) AS amount_in,
        MAX(IF(leg = 'out', mint)) AS mint_out,
        MAX(IF(leg = 'out', amount)) AS amount_out
      FROM legs
      WHERE rn = 1
      GROUP BY tx_id, outer_instruction_index, swap_ix
    )
    SELECT
      mint_in,
      mint_out,
      SUM(amount_in) AS amount_in,
      SUM(amount_out) AS amount_out
    FROM per_swap
    GROUP BY mint_in, mint_out
  `;

  const rows = await queryDuneSql(options, query);
  const dailyVolume = options.createBalances();

  // Count each swap once: the input side when it is a core asset (SOL, USDC, USDT...), otherwise
  // the output side. A swap with only one matched leg counts that leg.
  for (const row of rows) {
    if (row.mint_in && row.mint_out) {
      addOneToken({
        balances: dailyVolume,
        token0: row.mint_in,
        amount0: row.amount_in,
        token1: row.mint_out,
        amount1: row.amount_out,
      });
    } else if (row.mint_in) {
      dailyVolume.add(row.mint_in, row.amount_in);
    } else if (row.mint_out) {
      dailyVolume.add(row.mint_out, row.amount_out);
    }
  }

  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.SOLANA],
  start: "2026-02-25",
  dependencies: [Dependencies.DUNE],
  isExpensiveAdapter: true,
  methodology: {
    Volume:
      "Every successful SwapExactIn on the HadronFi programs, decoded on-chain from Dune (solana.instruction_calls joined to tokens_solana.transfers). Each swap's input and output transfers are matched by the swap's own vault and user accounts. Each swap counts once, valued on its core-asset side (SOL, USDC, USDT...) when it has one, otherwise on its output token. The input side is the gross amount the trader put in (the swap instruction's amount_in, before the protocol fee).",
  },
};

export default adapter;
