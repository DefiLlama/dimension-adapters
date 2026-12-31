import { Dependencies, FetchOptions, SimpleAdapter } from '../adapters/types'
import { CHAIN } from '../helpers/chains'
import { queryAllium } from '../helpers/allium'

const ZINC_MINT = 'zinc155BS4mSPk8GXQj4R5hkVDQXcW253pTYq5SGyfi'

const LABEL_MINING = 'Mining'

const fetch = async (options: FetchOptions) => {
  const dailyTokenIncentives = options.createBalances()

  const rows = await queryAllium(`
    SELECT COALESCE(SUM(raw_amount), 0) AS amount
    FROM solana.assets.transfers
    WHERE mint = '${ZINC_MINT}'
      AND type IN ('mintTo', 'mintToChecked')
      AND block_timestamp >= TO_TIMESTAMP_NTZ(${options.startTimestamp})
      AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp})
  `)

  const amount = rows[0]?.amount
  if (amount) {
    dailyTokenIncentives.add(ZINC_MINT, amount, LABEL_MINING)
  }

  return { dailyTokenIncentives }
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.SOLANA],
  start: '2026-05-26',
  deadFrom: '2026-08-20',
  dependencies: [Dependencies.ALLIUM],
  isExpensiveAdapter: true,
  methodology: {
    TokenIncentives: 'Tracks newly minted ZINC tokens distributed as mining rewards.',
  },
  breakdownMethodology: {
    TokenIncentives: {
      [LABEL_MINING]: 'ZINC minted via SPL Token mintTo instructions on Solana.',
    },
  },
}

export default adapter
