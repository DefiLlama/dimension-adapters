import { Dependencies, FetchOptions, SimpleAdapter } from '../adapters/types'
import { CHAIN } from '../helpers/chains'
import { queryAllium } from '../helpers/allium'

// ATTN SPL token mint on Solana (9 decimals)
const ATTN_MINT = 'H1kXUqEPkQNNeNjGNN5tuHf3nsQK2vB1jUA9c4RggpUf'
// Attention Mine game program executing mining reward mints (excludes the 100M ATTN initial launch mint via 668qJxLxbfuNsQ5boW9jcKQyfLGAQmNRepHG1tZGvbAA on 2026-09-08)
const GAME_PROGRAM = '4CcPUa2UTfVSwrGBHqHAysxGS8xXQmJVh7M5iQrgk5DT'

const LABEL_MINING = 'Mining'

const fetch = async (options: FetchOptions) => {
  const dailyTokenIncentives = options.createBalances()

  const rows = await queryAllium(`
    SELECT COALESCE(SUM(raw_amount), 0) AS amount
    FROM solana.assets.transfers
    WHERE mint = '${ATTN_MINT}'
      AND outer_program_id = '${GAME_PROGRAM}'
      AND type IN ('mintTo', 'mintToChecked')
      AND block_timestamp >= TO_TIMESTAMP_NTZ(${options.startTimestamp})
      AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp})
  `)

  const amount = rows[0]?.amount
  if (amount) {
    dailyTokenIncentives.add(ATTN_MINT, amount, LABEL_MINING)
  }

  return { dailyTokenIncentives }
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.SOLANA],
  start: '2026-09-08',
  dependencies: [Dependencies.ALLIUM],
  isExpensiveAdapter: true,
  methodology: {
    TokenIncentives: 'Tracks newly minted ATTN tokens emitted by the Attention Mine game program as mining rewards. Excludes the 100M ATTN initial launch mint.',
  },
  breakdownMethodology: {
    TokenIncentives: {
      [LABEL_MINING]: 'ATTN minted by the Attention Mine game program (4CcPUa2UTfVSwrGBHqHAysxGS8xXQmJVh7M5iQrgk5DT) via SPL Token mintTo instructions.',
    },
  },
}

export default adapter
