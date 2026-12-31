import { Dependencies, FetchOptions, SimpleAdapter } from '../adapters/types'
import { CHAIN } from '../helpers/chains'
import { queryAllium } from '../helpers/allium'

const JADE_MINT = 'Cvx1KNrtcSu7nxC26gH2MNNLNXpEqAXni5YEuSStfJfh'
const JADE_MINING_ACCOUNT = '72w2juaNEEp9PWAUu1DB7tYVccbbP2rwFw3Ca2KBe8on'

const LABEL_MINING = 'Mining'

const fetch = async (options: FetchOptions) => {
  const dailyTokenIncentives = options.createBalances()

  const rows = await queryAllium(`
    SELECT COALESCE(SUM(raw_amount), 0) AS amount
    FROM solana.assets.transfers
    WHERE mint = '${JADE_MINT}'
      AND token_acc_to = '${JADE_MINING_ACCOUNT}'
      AND type IN ('mintTo', 'mintToChecked')
      AND block_timestamp >= TO_TIMESTAMP_NTZ(${options.startTimestamp})
      AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp})
  `)

  const amount = rows[0]?.amount
  if (amount) {
    dailyTokenIncentives.add(JADE_MINT, amount, LABEL_MINING)
  }

  return { dailyTokenIncentives }
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.SOLANA],
  start: '2026-04-28',
  deadFrom: '2026-10-16',
  dependencies: [Dependencies.ALLIUM],
  isExpensiveAdapter: true,
  methodology: {
    TokenIncentives: 'Tracks newly minted JADE tokens distributed as mining rewards.',
  },
  breakdownMethodology: {
    TokenIncentives: {
      [LABEL_MINING]: 'JADE minted to the mining rewards token account via SPL Token mintTo instructions.',
    },
  },
}

export default adapter
