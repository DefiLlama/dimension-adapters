import { FetchOptions, SimpleAdapter } from "../adapters/types"
import { CHAIN } from "../helpers/chains"
import { METRIC } from "../helpers/metrics"
import { addOneToken } from "../helpers/prices"

// Icarus CL PoolFactory (Velodrome Slipstream fork), same factory as the TVL adapter
const FACTORY = '0x6f7DA11c13Ba09A153dA06d376044e5859Db607B'

const swapEvent = 'event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)'

const fetch = async (options: FetchOptions) => {
  const { api, getLogs, createBalances, chain } = options
  const pools: string[] = await api.fetchList({ lengthAbi: 'uint256:allPoolsLength', itemAbi: 'function allPools(uint256) view returns (address)', target: FACTORY })
  const token0s = await api.multiCall({ abi: 'address:token0', calls: pools })
  const token1s = await api.multiCall({ abi: 'address:token1', calls: pools })
  const feeRates = await api.multiCall({ abi: 'uint24:fee', calls: pools })
  const liquidity = await api.multiCall({ abi: 'uint128:liquidity', calls: pools })
  const stakedLiquidity = await api.multiCall({ abi: 'uint128:stakedLiquidity', calls: pools })
  const unstakedFeeRates = await api.multiCall({ abi: 'uint24:unstakedFee', calls: pools })
  const swapLogs = await getLogs({ targets: pools, eventAbi: swapEvent, flatten: false })

  const dailyVolume = createBalances()
  const dailyFees = createBalances()
  const dailyRevenue = createBalances()
  const dailySupplySideRevenue = createBalances()

  pools.forEach((_pool, i) => {
    const feeRate = feeRates[i] / 1e6
    const stakedShare = Number(liquidity[i]) > 0 ? Math.min(Number(stakedLiquidity[i]) / Number(liquidity[i]), 1) : 0
    const votersShare = stakedShare + (1 - stakedShare) * unstakedFeeRates[i] / 1e6
    swapLogs[i].forEach((log: any) => {
      const { token, amount } = addOneToken({ chain, balances: dailyVolume, token0: token0s[i], token1: token1s[i], amount0: log.amount0, amount1: log.amount1 })
      const fee = amount * feeRate
      dailyFees.add(token, fee, METRIC.SWAP_FEES)
      dailyRevenue.add(token, fee * votersShare, 'Swap Fees To Voters')
      dailySupplySideRevenue.add(token, fee * (1 - votersShare), 'Swap Fees To LPs')
    })
  })

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailyHoldersRevenue: dailyRevenue.clone(),
    dailySupplySideRevenue,
  }
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.RISE],
  start: '2026-01-26',
  methodology: {
    Volume: 'Value of tokens swapped on Icarus concentrated liquidity pools.',
    Fees: "Swap fees paid by traders, at each pool's fee rate.",
    UserFees: "Swap fees paid by traders, at each pool's fee rate.",
    Revenue: 'Swap fees paid to veIRS voters: all fees earned by liquidity staked in a gauge, plus a cut (10% by default) of the fees earned by unstaked liquidity. Icarus keeps no treasury share.',
    HoldersRevenue: 'Swap fees paid to veIRS voters: all fees earned by liquidity staked in a gauge, plus a cut (10% by default) of the fees earned by unstaked liquidity.',
    SupplySideRevenue: 'Swap fees kept by liquidity providers who have not staked their position in a gauge, after the voters\' cut.',
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.SWAP_FEES]: "Swap fees paid by traders, at each pool's fee rate.",
    },
    UserFees: {
      [METRIC.SWAP_FEES]: "Swap fees paid by traders, at each pool's fee rate.",
    },
    Revenue: {
      'Swap Fees To Voters': 'Fees earned by gauge-staked liquidity plus the cut taken from unstaked liquidity, paid to veIRS voters.',
    },
    HoldersRevenue: {
      'Swap Fees To Voters': 'Fees earned by gauge-staked liquidity plus the cut taken from unstaked liquidity, paid to veIRS voters.',
    },
    SupplySideRevenue: {
      'Swap Fees To LPs': 'Fees earned by liquidity not staked in a gauge, net of the voters\' cut.',
    },
  },
}

export default adapter
