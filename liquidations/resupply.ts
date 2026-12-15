import { FetchOptions, SimpleAdapter } from '../adapters/types'
import { CHAIN } from '../helpers/chains'

const registryAddress = "0x10101010E0C3171D894B71B3400668aF311e7D94"
// ResupplyPair.sol: Liquidate event emitted by each lending pair when a borrower is liquidated
const LiquidateEvent = 'event Liquidate(address indexed _borrower, uint256 _collateralForLiquidator, uint256 _sharesLiquidated, uint256 _amountLiquidatorToRepay)'

const abis = {
  getAllPairAddresses: 'address[]:getAllPairAddresses',
  collateral: 'address:collateral',
  underlying: 'address:underlying',
  convertToAssets: 'function convertToAssets(uint256 shares) view returns (uint256)',
}

const fetch = async (options: FetchOptions) => {
  const dailyCollateralLiquidated = options.createBalances()

  const pairs: string[] = await options.api.call({
    target: registryAddress,
    abi: abis.getAllPairAddresses,
  })
  if (!pairs.length) return { dailyCollateralLiquidated }

  const logsByPair: any[][] = await options.getLogs({
    targets: pairs,
    eventAbi: LiquidateEvent,
    flatten: false,
  })

  const seized = pairs
    .map((pair, i) => ({
      pair,
      shares: logsByPair[i].reduce((sum, log) => sum + BigInt(log._collateralForLiquidator), 0n),
    }))
    .filter((s) => s.shares > 0n)

  if (!seized.length) return { dailyCollateralLiquidated }

  // Pair collateral tokens are ERC-4626 lending vault shares (CurveLend / Fraxlend) whose underlying is crvUSD or frxUSD
  const [collaterals, underlyings] = await Promise.all([
    options.api.multiCall({ abi: abis.collateral, calls: seized.map((s) => s.pair) }),
    options.api.multiCall({ abi: abis.underlying, calls: seized.map((s) => s.pair) }),
  ])

  const assetAmounts = await options.api.multiCall({
    abi: abis.convertToAssets,
    calls: seized.map((s, i) => ({ target: collaterals[i], params: [s.shares.toString()] })),
  })

  seized.forEach((_, i) => {
    dailyCollateralLiquidated.add(underlyings[i], assetAmounts[i])
  })

  return { dailyCollateralLiquidated }
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ETHEREUM],
  start: '2025-03-13',
  methodology: {
    CollateralLiquidated: 'Total USD value of collateral seized in ResupplyPair Liquidate events, converted from ERC-4626 lending vault shares to the underlying asset (crvUSD or frxUSD) via convertToAssets.',
  },
}

export default adapter
