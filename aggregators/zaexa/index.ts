import { FetchOptions, SimpleAdapter } from '../../adapters/types'
import { CHAIN } from '../../helpers/chains'
import ADDRESSES from '../../helpers/coreAssets.json'
import { addOneToken } from '../../helpers/prices'

const SWAPPED_EVENT =
  'event Swapped(address indexed user, address indexed tokenIn, address indexed tokenOut, uint256 amountIn, uint256 amountOut, uint256 fee, address feeToken)'
const FEE_TAKEN_EVENT =
  'event FeeTaken(address indexed token, address indexed recipient, uint256 amount)'

const chainConfig: Record<string, { executor: string; weth: string; start: string }> = {
  // SwapExecutor v6, deployed 2026-11-10 (block 55726304)
  [CHAIN.BASE]: {
    executor: '0x5f3FCcfF3339DAa9eA7D2EBC3f77017D65467132',
    weth: ADDRESSES.base.WETH,
    start: '2026-11-10',
  },
  // SwapExecutor v6, deployed 2026-11-23 (block 121614235)
  [CHAIN.ROBINHOOD]: {
    executor: '0xC261E57cF5739A8a538884405600E4e45dF24802',
    weth: ADDRESSES.robinhood.WETH,
    start: '2026-11-23',
  },
}

const fetch = async (options: FetchOptions) => {
  const { executor, weth } = chainConfig[options.chain]
  const toWrapped = (token: string) => (token.toLowerCase() === ADDRESSES.null ? weth : token)
  const dailyVolume = options.createBalances()
  const dailyFees = options.createBalances()
  const dailyRevenue = options.createBalances()
  const dailyProtocolRevenue = options.createBalances()

  const swaps = await options.getLogs({ target: executor, eventAbi: SWAPPED_EVENT })
  for (const log of swaps) {
    addOneToken({
      chain: options.chain,
      balances: dailyVolume,
      token0: toWrapped(log.tokenIn),
      amount0: log.amountIn,
      token1: toWrapped(log.tokenOut),
      amount1: log.amountOut,
    })
  }

  const fees = await options.getLogs({ target: executor, eventAbi: FEE_TAKEN_EVENT })
  for (const log of fees) {
    dailyFees.add(log.token, log.amount, 'Swap Fees')
    dailyRevenue.add(log.token, log.amount, 'Swap Fees To Protocol')
    dailyProtocolRevenue.add(log.token, log.amount, 'Swap Fees To Protocol')
  }

  return { dailyVolume, dailyFees, dailyRevenue, dailyProtocolRevenue }
}

const methodology = {
  Volume: 'Volume of swaps routed through Zaexa on Base and Robinhood Chain. Excludes Solana swaps routed via Jupiter.',
  Fees: 'Protocol fee charged on swaps (currently 0%, capped at 1% by the contract).',
  Revenue: 'All swap fees, kept by Zaexa.',
  ProtocolRevenue: 'All swap fees, sent to the Zaexa fee recipient.',
}

const breakdownMethodology = {
  Fees: { 'Swap Fees': 'Protocol fee charged on swaps (currently 0%).' },
  Revenue: { 'Swap Fees To Protocol': 'Swap fees kept by Zaexa.' },
  ProtocolRevenue: { 'Swap Fees To Protocol': 'Swap fees sent to the Zaexa fee recipient.' },
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  methodology,
  breakdownMethodology,
}

export default adapter
