import { PromisePool } from '@supercharge/promise-pool'
import { FetchOptions, SimpleAdapter } from '../../adapters/types'
import { CHAIN } from '../../helpers/chains'
import fetchURL from '../../utils/fetchURL'
import { sleep } from '../../utils/utils'

const API_URL = 'https://mainnet-api1.bulk.trade/api/v1'
// Public mainnet launch: https://x.com/bulktrade/status/2096229604654551302.
// Candle range selection starts with the first complete minute at 13:31 UTC.
const MAINNET_VOLUME_START_TIMESTAMP = 1_788_615_060

interface Market {
  symbol: string
  quoteAsset: string
}

interface Candle {
  t: number
  T: number
  c: number
  v: number
}

const getHttpStatus = (error: unknown) => {
  const message = error instanceof Error ? error.message : ''
  const status = message.match(/status code (\d{3})/)?.[1]
  return status ? Number(status) : undefined
}

const fetch = async (options: FetchOptions) => {
  const markets: unknown = await fetchURL(`${API_URL}/exchangeInfo`)
  if (!Array.isArray(markets))
    throw new Error('BULK exchangeInfo response is invalid')

  const symbols = [...new Set(markets
    .filter((market: Market) => market?.quoteAsset === 'USD')
    .map((market: Market) => market.symbol))]
  if (!symbols.length || symbols.some(symbol => typeof symbol !== 'string' || !symbol.length))
    throw new Error('BULK exchangeInfo response has no valid USD markets')

  const startTime = Math.round(Math.max(options.startTimestamp, MAINNET_VOLUME_START_TIMESTAMP) / 60) * 60 * 1000
  const endTime = Math.round(options.endTimestamp / 60) * 60 * 1000
  const BATCH_SIZE = 5
  const results: number[] = []
  for (let i = 0; i < symbols.length; i += BATCH_SIZE) {
    if (i > 0)
      await sleep(1000)
    const { results: batchResults, errors } = await PromisePool
      .withConcurrency(BATCH_SIZE)
      .useCorrespondingResults()
      .for(symbols.slice(i, i + BATCH_SIZE))
      .process(async symbol => {
        const candles: unknown = await fetchURL(
          `${API_URL}/klines?symbol=${encodeURIComponent(symbol)}&interval=1m&startTime=${startTime}&endTime=${endTime}`,
        ).catch(async error => {
          // A ranged klines query answers HTTP 500 instead of [] for a market that has no candles at
          // all yet (PAPER-USD sat in exchangeInfo before its first trade, absent from /stats)
          const history: unknown = await fetchURL(`${API_URL}/klines?symbol=${encodeURIComponent(symbol)}&interval=1d`)
            .catch(historyError => {
              // A market with no candles at all can answer HTTP 404 on the daily history endpoint
              // (SUSPENDED NGAS-USD and SILVER-USD stay in exchangeInfo without any klines).
              if (getHttpStatus(historyError) === 404) {
                console.log(`BULK ${symbol} has no kline history (HTTP 404), counting zero volume`)
                return []
              }
              throw historyError
            })
          if (Array.isArray(history) && !history.length)
            return []
          throw error
        })
        if (!Array.isArray(candles))
          throw new Error(`BULK ${symbol} candle response is invalid`)

        let volume = 0
        let lastOpenTime = startTime - 1
        for (const candle of candles as Candle[]) {
          if (!Number.isFinite(candle?.t) || !Number.isFinite(candle?.T)
            || candle.t < startTime || candle.t >= endTime || candle.T <= candle.t || candle.T > endTime
            || candle.t <= lastOpenTime || !Number.isFinite(candle.c) || candle.c < 0
            || !Number.isFinite(candle.v) || candle.v < 0)
            throw new Error(`BULK ${symbol} candle response is invalid`)
          volume += candle.c * candle.v
          lastOpenTime = candle.t
        }
        if (!Number.isFinite(volume))
          throw new Error(`BULK ${symbol} candle volume is invalid`)
        return volume
      })
    if (errors.length)
      throw errors[0].raw ?? errors[0]
    results.push(...batchResults)
  }

  const dailyVolume = results.reduce((sum, volume) => sum + volume, 0)
  if (!Number.isFinite(dailyVolume) || dailyVolume < 0)
    throw new Error('BULK aggregate candle volume is invalid')
  return { dailyVolume }
}

const adapter: SimpleAdapter = {
  version: 2,
  // Twenty markets across 24 hourly slices triggers the public API's HTTP 429 limit; one daily
  // range keeps the run to one discovery request plus one bounded request per market.
  pullHourly: false,
  fetch,
  chains: [CHAIN.BULK],
  start: '2026-09-04',
  methodology: {
    Volume: 'One-sided perpetual volume for every trading USD market, calculated from BULK mainnet one-minute candles as base volume multiplied by each candle close price.',
  },
}

export default adapter
