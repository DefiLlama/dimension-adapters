import { FetchOptions, SimpleAdapter } from '../adapters/types'
import { CHAIN } from '../helpers/chains'
import { METRIC } from '../helpers/metrics'
import { httpGet } from '../utils/fetchURL'

// exchange-wide daily liquidation fees in USD, which go to LLP
const LIQUIDATION_FEE_URL = 'https://mainnet.zklighter.elliot.ai/api/v1/exchangeMetrics?period=all&kind=liquidation_fee'
const HTTP_TIMEOUT_MS = 30_000
const LIQUIDATION_FEES_TO_LLP = 'Liquidation Fees To LLP'

async function fetch(options: FetchOptions) {
  const res = await httpGet(LIQUIDATION_FEE_URL, { timeout: HTTP_TIMEOUT_MS })
  if (res.code !== 200 || !Array.isArray(res.metrics))
    throw new Error(`Lighter exchangeMetrics returned an unexpected payload: ${JSON.stringify(res).slice(0, 200)}`)

  const bucket = res.metrics.find((m: { timestamp: number }) => m.timestamp === options.startOfDay)
  if (!bucket) throw new Error(`Lighter liquidation fees for ${options.dateString} are not published yet`)
  const liquidationFeesUsd = bucket.data
  if (typeof liquidationFeesUsd !== 'number' || !Number.isFinite(liquidationFeesUsd) || liquidationFeesUsd < 0)
    throw new Error(`Lighter liquidation fees for ${options.dateString} are invalid: ${JSON.stringify(bucket)}`)

  const dailyFees = options.createBalances()
  const dailySupplySideRevenue = options.createBalances()
  dailyFees.addUSDValue(liquidationFeesUsd, METRIC.LIQUIDATION_FEES)
  dailySupplySideRevenue.addUSDValue(liquidationFeesUsd, LIQUIDATION_FEES_TO_LLP)

  return { dailyFees, dailyRevenue: 0, dailySupplySideRevenue }
}

const methodology = {
  Fees: 'Liquidation fees of up to 1% of the liquidated notional, which Lighter sends to the LLP. Market-making, backstop and funding PnL of the pool are not fees and are excluded.',
  Revenue: 'None: the LLP charges no operator fee and the protocol keeps none of the liquidation fees.',
  SupplySideRevenue: 'All liquidation fees, which accrue to LLP depositors.',
}

const breakdownMethodology = {
  Fees: {
    [METRIC.LIQUIDATION_FEES]: 'Liquidation fees paid by traders whose positions are liquidated on Lighter, across all markets.',
  },
  SupplySideRevenue: {
    [LIQUIDATION_FEES_TO_LLP]: 'Liquidation fees sent to the LLP, owned by its depositors.',
  },
}

const adapter: SimpleAdapter = {
  note: "Changes to this adapter's revenue methodology require further approval before merging: a Trueo market depends on this data.",
  version: 1, // the source only serves daily buckets
  fetch,
  chains: [CHAIN.ZK_LIGHTER],
  start: '2025-01-17',
  methodology,
  breakdownMethodology,
  doublecounted: true, // also the supply side of fees/lighterv2
}

export default adapter
