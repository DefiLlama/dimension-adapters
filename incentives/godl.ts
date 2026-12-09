import { Dependencies, FetchOptions, SimpleAdapter } from '../adapters/types'
import { CHAIN } from '../helpers/chains'
import { queryAllium } from '../helpers/allium'

const GODL_MINT = 'GodL6KZ9uuUoQwELggtVzQkKmU1LfqmDokPibPeDKkhF'

const LABEL_MINING = 'Mining'

const fetch = async (options: FetchOptions) => {
  const dailyTokenIncentives = options.createBalances()

  const rows = await queryAllium(`
    SELECT COALESCE(SUM(raw_amount), 0) AS amount
    FROM solana.assets.transfers
    WHERE mint = '${GODL_MINT}'
      AND type IN ('mintTo', 'mintToChecked')
      AND block_timestamp >= TO_TIMESTAMP_NTZ(${options.startTimestamp})
      AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp})
  `)

  const amount = rows[0]?.amount
  if (amount) {
    dailyTokenIncentives.add(GODL_MINT, amount, LABEL_MINING)
  }

  return { dailyTokenIncentives }
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.SOLANA],
  start: '2025-11-18',
  dependencies: [Dependencies.ALLIUM],
  isExpensiveAdapter: true,
  methodology: {
    TokenIncentives: 'Tracks newly minted GODL tokens distributed as mining rewards.',
  },
  breakdownMethodology: {
    TokenIncentives: {
      [LABEL_MINING]: 'GODL minted via SPL Token mintTo instructions on Solana.',
    },
  },
}

export default adapter
