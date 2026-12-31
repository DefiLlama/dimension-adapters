import { Dependencies, FetchOptions, SimpleAdapter } from '../adapters/types'
import { CHAIN } from '../helpers/chains'
import { queryAllium } from '../helpers/allium'

// RUSH SPL token mint on Solana (9 decimals)
const RUSH_MINT = 'SATqS9DYpLQsM2z51P4QCoqJRHa5wboV4qjJerJRUSH'
// Satrush on-chain program executing per-round mining mints
const SATRUSH_PROGRAM = 'satRushGBRY2vgapeTAkoxz26vL2cYqyPi6CnBj7Tco'
// Token account receiving per-round RUSH mining rewards (excludes the 52,500 RUSH genesis mint on 2026-09-10)
const RUSH_MINING_ACCOUNT = '5TXwoXUSh4CurSy421uyGRbwDJadkFSy7nPEbp9sxBwH'

const LABEL_MINING = 'Mining'

const fetch = async (options: FetchOptions) => {
  const dailyTokenIncentives = options.createBalances()

  const rows = await queryAllium(`
    SELECT COALESCE(SUM(raw_amount), 0) AS amount
    FROM solana.assets.transfers
    WHERE mint = '${RUSH_MINT}'
      AND token_acc_to = '${RUSH_MINING_ACCOUNT}'
      AND outer_program_id = '${SATRUSH_PROGRAM}'
      AND type IN ('mintTo', 'mintToChecked')
      AND block_timestamp >= TO_TIMESTAMP_NTZ(${options.startTimestamp})
      AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp})
  `)

  const amount = rows[0]?.amount
  if (amount) {
    dailyTokenIncentives.add(RUSH_MINT, amount, LABEL_MINING)
  }

  return { dailyTokenIncentives }
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.SOLANA],
  start: '2026-09-10',
  dependencies: [Dependencies.ALLIUM],
  isExpensiveAdapter: true,
  methodology: {
    TokenIncentives: 'Tracks newly minted RUSH tokens distributed per round as mining rewards (winning block, losing blocks, Sat Strike pot, and Epoch pot). Excludes the 2.5% genesis mint.',
  },
  breakdownMethodology: {
    TokenIncentives: {
      [LABEL_MINING]: 'RUSH minted to the Satrush mining rewards token account via SPL Token mintTo instructions.',
    },
  },
}

export default adapter
