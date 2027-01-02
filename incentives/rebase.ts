import { Dependencies, FetchOptions, SimpleAdapter } from '../adapters/types'
import { queryAllium } from '../helpers/allium'
import { timeFilter, u64 } from '../helpers/alliumSolanaEvents'
import { CHAIN } from '../helpers/chains'

// https://github.com/rebasedag/rebase-protocol/blob/main/config/mainnet.json
const REBASE = '5tConchMtiR35zP76Vbz1uv8xoG5APhwchX36Cj8base'
// The router's signing PDA, derived from the seed "mint".
const ISSUER = 'C4jVR8mWY2Fqvz59V9Qik4kDw8ziZwibW6ruqiN7T9d6'
const SPL_TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
const REWARDS = 'Farm rewards'

const fetch = async (options: FetchOptions) => {
  // Farm withdrawals use SPL MintToChecked (0x0e, u64 amount, 6 decimals).
  // Pool and treasury issuance use MintTo (0x07), including in batched transactions.
  // https://github.com/rebasedag/rebase-protocol/blob/main/programs/farm/src/fixture.rs
  // https://github.com/rebasedag/rebase-protocol/blob/main/programs/treasury/src/damm.rs
  const [row] = await queryAllium(`
    SELECT
      IFF(COUNT(*) = 0, '0', TO_VARCHAR(SUM(${u64('data_hex', 1)}))) AS amount,
      EXISTS (SELECT 1 FROM solana.raw.inner_instructions
        WHERE block_timestamp >= TO_TIMESTAMP_NTZ(${options.endTimestamp})
          AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp + 900})) AS indexed
    FROM solana.raw.inner_instructions
    WHERE ${timeFilter(options)}
      AND parent_tx_success
      AND program_id = '${SPL_TOKEN}'
      AND accounts[0]::STRING = '${REBASE}'
      AND accounts[2]::STRING = '${ISSUER}'
      AND LENGTH(data_hex) = 20
      AND UPPER(LEFT(data_hex, 2)) = '0E'
      AND RIGHT(data_hex, 2) = '06'
  `)

  if (!row?.indexed || row.amount == null)
    throw new Error(`reBase: incomplete Allium data for the window ending at ${options.endTimestamp}`)

  const dailyTokenIncentives = options.createBalances()
  if (row.amount !== '0') dailyTokenIncentives.add(REBASE, row.amount, REWARDS)
  return { dailyTokenIncentives }
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.SOLANA],
  start: '2026-12-22',
  dependencies: [Dependencies.ALLIUM],
  isExpensiveAdapter: true,
  methodology: {
    TokenIncentives: 'Counts reBase minted to farmers when they withdraw SOL, excluding unclaimed rewards, initial supply, pool rebases and treasury mints.',
  },
  breakdownMethodology: {
    TokenIncentives: {
      [REWARDS]: 'New reBase tokens paid to SOL depositors on withdrawal, recorded when the claim succeeds.',
    },
  },
}

export default adapter
