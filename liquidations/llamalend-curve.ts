import { FetchOptions, SimpleAdapter } from '../adapters/types'
import { CHAIN } from '../helpers/chains'
import { OneWayLendingFactories } from '../fees/llamalend-curve'
import { fetchLlammaLiquidations, getLlamaLendMarkets } from '../helpers/curve/liquidations'

// 2026-03-02 sDOLA/crvUSD market (controller 0xad444663c6c92b497225c6ce65fee2e7f78bfb86) flash-loan +
// donation oracle-inflation exploit that forced hard liquidations on 28 borrowers (~$24.6M crvUSD)
const excludeTxHashes: Record<string, string[]> = {
  [CHAIN.ETHEREUM]: [
    '0xb93506af8f1a39f6a31e2d34f5f6a262c2799fef6e338640f42ab8737ed3d8a4', // block 24566937, 27 positions
    '0xb484224883464bdb1a998508009b95059ca22608962755bd9ebaf3f70286c7a9', // block 24567962, follow-up liquidation
  ],
}

const fetch = async (options: FetchOptions) => {
  const markets = await getLlamaLendMarkets(options, OneWayLendingFactories[options.chain])
  return fetchLlammaLiquidations(options, markets, excludeTxHashes[options.chain])
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  adapter: Object.fromEntries(Object.entries(OneWayLendingFactories).map(([chain, { start }]) => [chain, { fetch, start }])),
  methodology: {
    CollateralLiquidated: 'Collateral and borrowed token taken from the borrower\'s LLAMMA position in Controller Liquidate events (hard liquidations). Self-liquidations, where the borrower closes their own loan, are excluded. Soft liquidation inside LLAMMA is not counted.',
  },
}

export default adapter
