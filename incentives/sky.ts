import { FetchOptions, SimpleAdapter } from '../adapters/types'
import { CHAIN } from '../helpers/chains'

const SKY_TOKEN = '0x56072c95faa701256059aa122697b133aded9279'
const INCENTIVES = '0x0650caf159c5a49f711e8169d4336ecb9b950275'
const REWARD_PAID_ABI = 'event RewardPaid(address indexed user, uint256 reward)'

const LABEL_FARMING_REWARDS = 'Farming Rewards'

const fetch = async (options: FetchOptions) => {
  const dailyTokenIncentives = options.createBalances()

  const logs = await options.getLogs({
    target: INCENTIVES,
    eventAbi: REWARD_PAID_ABI,
  })

  for (const log of logs) {
    dailyTokenIncentives.add(SKY_TOKEN, log.reward, LABEL_FARMING_REWARDS)
  }

  return { dailyTokenIncentives }
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ETHEREUM],
  start: '2024-09-24',
  methodology: {
    TokenIncentives: 'Tracks SKY farming rewards distributed through the Sky Incentives contract.',
  },
  breakdownMethodology: {
    TokenIncentives: {
      [LABEL_FARMING_REWARDS]: 'Tracks RewardPaid events from the Sky Incentives contract, representing SKY distributed to liquidity providers and stakers.',
    },
  },
}

export default adapter
