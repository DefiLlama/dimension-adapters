import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { chainConfig, getTrades } from "../../fees/maxxing";

// MAXXING (https://maxxing.ad) trading volume: the quote side of every buy and sell of a MAXXING coin, from the Buy / Sell events
// of the MAXXING Uniswap v4 hook (see fees/maxxing). Buys count the quote paid including fees, sells the quote out of the pool
// before fees. The pools sit in the shared Uniswap v4 PoolManager, which dexs/uniswap-v4 also tracks: hence doublecounted.

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances()
  for (const t of await getTrades(options)) dailyVolume.add(t.quote, t.volume)
  return { dailyVolume }
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  doublecounted: true, // the same swaps are counted by the uniswap-v4 adapter (same PoolManager)
  methodology: {
    Volume: 'Quote-coin value of every buy and sell of a MAXXING coin, from the MAXXING Uniswap v4 hook\'s Buy and Sell events.',
  },
}

export default adapter
