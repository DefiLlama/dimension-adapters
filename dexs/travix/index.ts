import { CHAIN } from '../../helpers/chains'
import type { FetchOptions, SimpleAdapter } from '../../adapters/types'
import { httpGet } from '../../utils/fetchURL'
import { volumeBetween } from './volume'

const fetch = async (options: FetchOptions) => {
  // Match the per-request timeout in dexs/uxuy-perps-v2.ts for blocks and every fills page.
  const result = await volumeBetween(options.startTimestamp, options.endTimestamp, url => httpGet(url, { timeout: 30_000 }))
  const dailyVolume = options.createBalances()
  dailyVolume.addUSDValue(Number(result.amount))
  return { dailyVolume }
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  chains: [CHAIN.TRAVIX],
  start: '2026-12-12',
  fetch,
  methodology: {
    Volume: 'USD notional of successful on-chain perpetual fills on Travix mainnet. Each compact trade is counted once by transaction hash and trade index, using price times quantity and confirmation block time in the requested interval. USDC is valued at 1 USD.',
  },
}
export default adapter
