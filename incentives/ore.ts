import { Dependencies, FetchOptions, SimpleAdapter } from '../adapters/types'
import { CHAIN } from '../helpers/chains'
import { queryAllium } from '../helpers/allium'

const ORE_MINT = 'oreoU2P8bN6jkk3jbaiVxYnG1dCXcYxwhwyK9jSybcp'
const ORE_MINING_ACCOUNT = 'GwZS8yBuPPkPgY4uh7eEhHN5EEdpkf7EBZ1za6nuP3wF'

const LABEL_MINING = 'Mining'

const fetch = async (options: FetchOptions) => {
  const dailyTokenIncentives = options.createBalances()

  const rows = await queryAllium(`
    SELECT COALESCE(SUM(raw_amount), 0) AS amount
    FROM solana.assets.transfers
    WHERE mint = '${ORE_MINT}'
      AND token_acc_to = '${ORE_MINING_ACCOUNT}'
      AND type IN ('mintTo', 'mintToChecked')
      AND block_timestamp >= TO_TIMESTAMP_NTZ(${options.startTimestamp})
      AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp})
  `)

  const amount = rows[0]?.amount
  if (amount) {
    dailyTokenIncentives.add(ORE_MINT, amount, LABEL_MINING)
  }

  return { dailyTokenIncentives }
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.SOLANA],
  start: '2025-08-13',
  dependencies: [Dependencies.ALLIUM],
  isExpensiveAdapter: true,
  methodology: {
    TokenIncentives: 'Tracks newly minted ORE tokens distributed as mining rewards.',
  },
  breakdownMethodology: {
    TokenIncentives: {
      [LABEL_MINING]: 'ORE minted to the mining rewards token account via SPL Token mintTo instructions.',
    },
  },
}

export default adapter
