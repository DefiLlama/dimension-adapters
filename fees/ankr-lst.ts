import ADDRESSES from '../helpers/coreAssets.json'
import { Adapter, FetchOptions } from '../adapters/types'
import { CHAIN } from '../helpers/chains'
import { METRIC } from '../helpers/metrics'

type LiquidStakingToken = { token: string; feeRate: number; priceKey?: string }

// feeRate: Ankr's commission on staking rewards, from Ankr docs (FLOW assumed 10%)
// priceKey: what ratio() is quoted in, the chain's gas token unless set
const chainConfig: Record<string, LiquidStakingToken[]> = {
  [CHAIN.ETHEREUM]: [
    { token: '0xE95A203B1a91a908F9B9CE46459d101078c2c3cb', feeRate: 0.1 },
    // ankrPOL earns MATIC/POL; ethereum MATIC/POL have no price in 2021, polygon WPOL does
    { token: '0x26dcfbfa8bc267b250432c01c982eaf81cc5480c', feeRate: 0.05, priceKey: `${CHAIN.POLYGON}:${ADDRESSES.polygon.WMATIC_2}` },
  ],
  // the flow gas token has no price, WFLOW does
  [CHAIN.FLOW]: [{ token: ADDRESSES.flow.ankrFLOWEVM, feeRate: 0.1, priceKey: `${CHAIN.FLOW}:${ADDRESSES.flow.WFLOW}` }],
  [CHAIN.BSC]: [{ token: '0x52F24a5e03aee338Da5fd9Df68D2b6FAe1178827', feeRate: 0.1 }],
  [CHAIN.AVAX]: [{ token: '0xc3344870d52688874b06d844E0C36cc39FC727F6', feeRate: 0.1 }],
  [CHAIN.FANTOM]: [{ token: '0xcfc785741dc0e98ad4c9f6394bb9d43cd1ef5179', feeRate: 0.15 }],
}

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances()
  const dailyRevenue = options.createBalances()
  const dailySupplySideRevenue = options.createBalances()

  const tokens = chainConfig[options.chain]
  const targets = tokens.map(({ token }) => token)
  const [totalSupplies, ratiosBefore, ratiosAfter] = await Promise.all([
    options.fromApi.multiCall({ abi: 'uint256:totalSupply', calls: targets }),
    options.fromApi.multiCall({ abi: 'uint256:ratio', calls: targets }),
    options.toApi.multiCall({ abi: 'uint256:ratio', calls: targets }),
  ])

  tokens.forEach(({ feeRate, priceKey = `${options.chain}:${ADDRESSES.null}` }, i) => {
    const holderRewards = totalSupplies[i] * (1e18 / ratiosAfter[i] - 1e18 / ratiosBefore[i])
    const grossRewards = holderRewards / (1 - feeRate)

    dailyFees.addTokenVannila(priceKey, grossRewards, METRIC.STAKING_REWARDS)
    dailyRevenue.addTokenVannila(priceKey, grossRewards * feeRate, METRIC.PROTOCOL_FEES)
    dailySupplySideRevenue.addTokenVannila(priceKey, holderRewards, METRIC.STAKING_REWARDS)
  })

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  }
}

const methodology = {
  Fees: 'Total staking rewards earned from Liquid Staking only (before protocol fee). Does not include RPC/API, flash loans, or other Ankr services.',
  Revenue: 'Protocol fee collected by Ankr from Liquid Staking (10% on most chains, 15% on FTM, 5% on POL).',
  ProtocolRevenue: 'All of the protocol fee collected by Ankr from Liquid Staking.',
  SupplySideRevenue: 'Staking rewards distributed to liquid staking token holders after fees.',
}

const breakdownMethodology = {
  Fees: {
    [METRIC.STAKING_REWARDS]: 'Total staking rewards earned from Liquid Staking before protocol commission.',
  },
  Revenue: {
    [METRIC.PROTOCOL_FEES]: 'Commission taken by Ankr from staking rewards (5-15% depending on chain).',
  },
  ProtocolRevenue: {
    [METRIC.PROTOCOL_FEES]: 'Commission taken by Ankr from staking rewards (5-15% depending on chain).',
  },
  SupplySideRevenue: {
    [METRIC.STAKING_REWARDS]: 'Net staking rewards distributed to liquid staking token holders after protocol commission.',
  },
}

const adapter: Adapter = {
  version: 2,
  pullHourly: true,
  adapter: {
    [CHAIN.ETHEREUM]: {
      fetch,
      start: '2021-12-01',
    },
    [CHAIN.BSC]: {
      fetch,
      start: '2022-12-08',
    },
    [CHAIN.AVAX]: {
      fetch,
      start: '2022-06-07',
    },
    [CHAIN.FANTOM]: {
      fetch,
      start: '2022-05-04',
    },
    [CHAIN.FLOW]: {
      fetch,
      start: '2024-09-06',
    },
  },
  methodology,
  breakdownMethodology,
  // ratio() can move back (slashing, penalties)
  allowNegativeValue: true,
}

export default adapter
