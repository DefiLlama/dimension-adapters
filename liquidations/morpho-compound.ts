import ADDRESSES from '../helpers/coreAssets.json'
import { FetchOptions, SimpleAdapter } from '../adapters/types'
import { CHAIN } from '../helpers/chains'

const MORPHO = '0x8888882f8f843896699869179fB6E4f7e3B58888'
const LiquidatedEvent = 'event Liquidated(address _liquidator, address indexed _liquidated, address indexed _poolTokenBorrowed, uint256 _amountRepaid, address indexed _poolTokenCollateral, uint256 _amountSeized)'

const fetch = async (options: FetchOptions) => {
  const dailyCollateralLiquidated = options.createBalances()

  const events = await options.getLogs({ target: MORPHO, eventAbi: LiquidatedEvent })
  if (!events.length) return { dailyCollateralLiquidated }

  // cETH has no underlying(), so it falls back to WETH
  const cTokens = [...new Set(events.map((event: any) => event._poolTokenCollateral.toLowerCase()))]
  const underlyings = await options.api.multiCall({ abi: 'address:underlying', calls: cTokens, permitFailure: true })
  const underlyingOf: Record<string, string> = {}
  cTokens.forEach((cToken, i) => { underlyingOf[cToken] = underlyings[i] ?? ADDRESSES.ethereum.WETH })

  for (const event of events)
    dailyCollateralLiquidated.add(underlyingOf[event._poolTokenCollateral.toLowerCase()], event._amountSeized)

  return { dailyCollateralLiquidated }
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ETHEREUM],
  start: '2022-05-28',
  methodology: {
    CollateralLiquidated: 'Total USD value of collateral seized from Morpho Optimizer (Compound) borrowers, from Liquidated events on the Morpho contract. Liquidations on the underlying Compound V2 pools are not counted.',
  },
}

export default adapter
