import ADDRESSES from '../helpers/coreAssets.json'
import * as sdk from '@defillama/sdk'
import { FetchOptions, SimpleAdapter } from '../adapters/types'
import { CHAIN } from '../helpers/chains'
import { getTronGridEvents, TRONGRID_DELAY_MS } from '../helpers/tron'
import { sleep } from '../utils/utils'

// JustLend is a Compound V2 fork. The repaid jToken emits
// LiquidateBorrow(liquidator, borrower, repayAmount, cTokenCollateral, seizeTokens).
// seizeTokens is in collateral jToken.
const comptroller = 'TGjYzgCyPobsNS9n6WcbdLVR9dH7mWqFx7'
const jTRX = 'TE2RzoSV3wFK99w6J9UnnZ4vLfXYoxvRwP'

const fetch = async (options: FetchOptions) => {
  const dailyCollateralLiquidated = options.createBalances()

  const api = new sdk.ChainApi({ chain: options.chain })
  const markets: string[] = (await api.call({ abi: 'address[]:getAllMarkets', target: comptroller })).map(sdk.tron.unhexifyTarget)
  const liquidationIncentive = BigInt(await api.call({ abi: 'uint256:liquidationIncentiveMantissa', target: comptroller }))
  const tokenMarkets = markets.filter(m => m !== jTRX)
  const underlyings: string[] = await api.multiCall({ abi: 'address:underlying', calls: tokenMarkets })

  for (const market of markets) {
    const underlying = market === jTRX ? ADDRESSES.tron.WTRX : sdk.tron.unhexifyTarget(underlyings[tokenMarkets.indexOf(market)])
    const events = await getTronGridEvents(market, 'LiquidateBorrow', options.fromTimestamp, options.toTimestamp)
    for (const { result } of events)
      dailyCollateralLiquidated.add(underlying, (BigInt(result.repayAmount) * liquidationIncentive) / BigInt(1e18))
    await sleep(TRONGRID_DELAY_MS)
  }

  return { dailyCollateralLiquidated }
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.TRON],
  start: '2020-12-08',
  methodology: {
    CollateralLiquidated: 'Total USD value of collateral seized in JustLend liquidations, valued as the debt repaid by the liquidator plus the 8% liquidation incentive.',
  },
}

export default adapter
