import ADDRESSES from '../helpers/coreAssets.json'
import { CHAIN } from '../helpers/chains'
import { FetchOptions, SimpleAdapter } from '../adapters/types'

const comptrollers: Array<string> = [
  '0x8312A8d5d1deC499D00eb28e1a2723b13aA53C1e',
  '0x7E0067CEf1e7558daFbaB3B1F8F6Fa75Ff64725f',
]
// Tectonic is a Compound V2 fork on Cronos; tTokens emit the standard non-indexed LiquidateBorrow
const LiquidateBorrowEvent = 'event LiquidateBorrow(address liquidator, address borrower, uint256 repayAmount, address cTokenCollateral, uint256 seizeTokens)'

const abis = {
  getAllMarkets: 'address[]:getAllMarkets',
  underlying: 'address:underlying',
  exchangeRateStored: 'uint256:exchangeRateStored',
}

// Native CRO markets (tCROd, tCROl) have no underlying(); their collateral is native CRO, priced via the null address
const NATIVE_MARKETS = new Set([
  '0xf4ff4b8ee660d4276eda17e79094a7cc519e9606', // tCROd
  '0x972173afb7eefb80a0815831b318a643442ad0c1', // tCROl
])

const fetch = async (options: FetchOptions) => {
  const dailyCollateralLiquidated = options.createBalances()

  const tTokens: string[] = (
    await options.api.multiCall({ abi: abis.getAllMarkets, calls: comptrollers, permitFailure: true })
  ).filter(Boolean).flat()
  if (!tTokens.length) return { dailyCollateralLiquidated }

  const underlyings = await options.api.multiCall({ abi: abis.underlying, calls: tTokens, permitFailure: true })
  const exchangeRates = await options.api.multiCall({ abi: abis.exchangeRateStored, calls: tTokens })

  const markets: Record<string, { underlying: string; exchangeRate: bigint }> = {}
  tTokens.forEach((tToken, i) => {
    let underlying = underlyings[i]
    if (!underlying) {
      if (!NATIVE_MARKETS.has(tToken.toLowerCase())) throw new Error(`tectonic: underlying() failed for ${tToken}`)
      underlying = ADDRESSES.null
    }
    markets[tToken.toLowerCase()] = { underlying, exchangeRate: BigInt(exchangeRates[i]) }
  })

  const events = await options.getLogs({ targets: tTokens, eventAbi: LiquidateBorrowEvent })
  for (const event of events) {
    const market = markets[event.cTokenCollateral.toLowerCase()]
    if (!market) throw new Error(`tectonic: unknown collateral market ${event.cTokenCollateral}`)
    // seizeTokens is in tToken units; exchangeRateStored is scaled by 1e18
    dailyCollateralLiquidated.add(market.underlying, (BigInt(event.seizeTokens) * market.exchangeRate) / BigInt(1e18))
  }

  return { dailyCollateralLiquidated }
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.CRONOS],
  start: '2021-12-22',
  methodology: {
    CollateralLiquidated: 'Total USD value of collateral seized in Tectonic LiquidateBorrow events across active pools, converted from tToken units to underlying via exchangeRateStored.',
  },
}

export default adapter
