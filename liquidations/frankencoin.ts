import { FetchOptions, SimpleAdapter } from '../adapters/types'
import { CHAIN } from '../helpers/chains'

// Frankencoin MintingHub V1 and V2 on Ethereum Mainnet (both return zchf = 0xB58E61C3098d85632Df34EecfB899A1Ed80921cB)
const MINTING_HUBS = [
  '0x7546762fdb1a6d9146b33960545c3f6394265219', // MintingHub V1
  '0xde12b620a8a714476a97efd14e6f7180ca653557', // MintingHub V2
]

const ChallengeSucceededEvent = 'event ChallengeSucceeded(address indexed position, uint256 number, uint256 bid, uint256 acquiredCollateral, uint256 challengeSize)'

const fetch = async (options: FetchOptions) => {
  const dailyCollateralLiquidated = options.createBalances()

  const logs = await options.getLogs({
    targets: MINTING_HUBS,
    eventAbi: ChallengeSucceededEvent,
  })
  if (!logs.length) return { dailyCollateralLiquidated }

  const uniquePositions = [...new Set(logs.map((log: any) => log.position.toLowerCase()))]
  const collaterals: string[] = await options.api.multiCall({
    abi: 'address:collateral',
    calls: uniquePositions,
  })
  const collateralByPosition: Record<string, string> = {}
  uniquePositions.forEach((pos, i) => {
    collateralByPosition[pos] = collaterals[i]
  })

  for (const log of logs) {
    const collateral = collateralByPosition[log.position.toLowerCase()]
    dailyCollateralLiquidated.add(collateral, log.acquiredCollateral)
  }

  return { dailyCollateralLiquidated }
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ETHEREUM],
  start: '2023-10-28',
  methodology: {
    CollateralLiquidated: 'Total USD value of collateral acquired by bidders in Frankencoin MintingHub V1 and V2 ChallengeSucceeded auction events.',
  },
}

export default adapter
