/**
 * Zaexa — DEX aggregator (https://zaexa.com)
 *
 * Every swap goes through Zaexa's own SwapExecutor contract, which emits one
 * `Swapped` event per order. Volume = amountIn of every Swapped event, valued in
 * tokenIn. amountIn is the input actually consumed (unspent input refunded to the
 * user is already subtracted onchain). Native ETH appears as address(0) in
 * tokenIn and is valued as the chain's WETH.
 *
 * Fees = FeeTaken events (protocol fee, currently 0 bps, hard cap 1%).
 *
 * Solana swaps are routed through Jupiter with no onchain marker that would
 * separate them from other Jupiter volume, so they are not counted here.
 */
import { FetchOptions, SimpleAdapter } from '../../adapters/types'
import { CHAIN } from '../../helpers/chains'

const SWAPPED_EVENT =
  'event Swapped(address indexed user, address indexed tokenIn, address indexed tokenOut, uint256 amountIn, uint256 amountOut, uint256 fee, address feeToken)'
const FEE_TAKEN_EVENT =
  'event FeeTaken(address indexed token, address indexed recipient, uint256 amount)'

const NATIVE = '0x0000000000000000000000000000000000000000'

const chainConfig: Record<string, { executor: string; weth: string; start: string }> = {
  // SwapExecutor v6, deployed 2026-11-10 (block 55726304)
  [CHAIN.BASE]: {
    executor: '0x5f3FCcfF3339DAa9eA7D2EBC3f77017D65467132',
    weth: '0x4200000000000000000000000000000000000006', // WETH9 OP Stack predeploy
    start: '2026-11-10',
  },
  // SwapExecutor v6, deployed 2026-11-23 (block 121614235)
  [CHAIN.ROBINHOOD]: {
    executor: '0xC261E57cF5739A8a538884405600E4e45dF24802',
    weth: '0x0bd7d308f8e1639fab988df18a8011f41eacad73', // WETH on Robinhood Chain, the wrapped token the chain's DEX pools pair against
    start: '2026-11-23',
  },
}

const fetch = async (options: FetchOptions) => {
  const { executor, weth } = chainConfig[options.chain]
  const dailyVolume = options.createBalances()
  const dailyFees = options.createBalances()
  const dailyRevenue = options.createBalances()

  const swaps = await options.getLogs({ target: executor, eventAbi: SWAPPED_EVENT })
  for (const log of swaps) {
    const token = log.tokenIn.toLowerCase() === NATIVE ? weth : log.tokenIn
    dailyVolume.add(token, log.amountIn)
  }

  const fees = await options.getLogs({ target: executor, eventAbi: FEE_TAKEN_EVENT })
  for (const log of fees) {
    dailyFees.add(log.token, log.amount, 'Swap Fees')
    dailyRevenue.add(log.token, log.amount, 'Swap Fees To Protocol')
  }

  return { dailyVolume, dailyFees, dailyRevenue }
}

const methodology = {
  Volume: 'Sum of amountIn of every Swapped event emitted by the Zaexa SwapExecutor, valued in the input token (native ETH valued as WETH). Solana swaps are routed through Jupiter without an onchain marker and are not counted.',
  Fees: 'FeeTaken events emitted by the SwapExecutor (protocol fee, currently 0 bps, hard capped at 1%).',
  Revenue: 'All protocol fees go to the Zaexa fee recipient.',
}

const breakdownMethodology = {
  Fees: { 'Swap Fees': 'Protocol fee taken by the SwapExecutor on a swap (currently 0 bps).' },
  Revenue: { 'Swap Fees To Protocol': 'Protocol fee sent to the Zaexa fee recipient.' },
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
