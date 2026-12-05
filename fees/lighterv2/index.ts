// Changes to this adapter's revenue methodology require further approval before merging:
// a Trueo market depends on this data.

import { FetchOptions, FetchResultV2, SimpleAdapter } from '../../adapters/types'
import { CHAIN } from '../../helpers/chains'
import { METRIC } from '../../helpers/metrics'
import fetchURL from '../../utils/fetchURL'
import PromisePool from '@supercharge/promise-pool'

const TREASURY_ACCOUNT_INDEX = 0
const MAX_TRADES_PER_REQUEST = 100
const BUYBACK_MARKET_INDEX = 2049
const MAX_TRADE_PAGES = 600
const API_BASE = 'https://mainnet.zklighter.elliot.ai/api/v1'
const RATE_LIMIT_PER_MINUTE = 200

interface MarketTrade {
  timestamp: number
  usd_amount: string
  bid_account_id: number
}

interface TradesResponse {
  code: number
  next_cursor?: string
  trades?: MarketTrade[]
}

interface ExchangeMetricResponse {
  code: number
  metrics: Array<{
    timestamp: number
    data: number
  }>
}

interface OrderBookDetail {
  symbol: string
  market_id: number
  market_type: string
  status: string
}

interface OrderBookDetailsResponse {
  code: number
  order_book_details: OrderBookDetail[]
}

/** Fetches LIT buyback USD value from treasury account trades within a time range.
 * Buybacks occur on market_index 2049 (LIT/USDC), where the treasury is the bidder.
 */
async function fetchBuybacks(startTimestamp: number, endTimestamp: number): Promise<number> {
  const query = `market_id=${BUYBACK_MARKET_INDEX}&account_index=${TREASURY_ACCOUNT_INDEX}&sort_by=timestamp&limit=${MAX_TRADES_PER_REQUEST}`
  const day = new Date(startTimestamp * 1000).toISOString().slice(0, 10)
  let url = `${API_BASE}/trades?${query}&from=${endTimestamp}`
  let totalBuybackUsd = 0

  for (let page = 0; page < MAX_TRADE_PAGES; page++) {
    const res: TradesResponse = await fetchURL(url)
    const trades = res?.trades
    if (!Array.isArray(trades)) throw new Error(`Lighter buybacks: no trades in the response for ${day}`)

    for (const trade of trades) {
      const tradeTime = Math.floor(Number(trade.timestamp) / 1000)
      if (!Number.isFinite(tradeTime) || tradeTime >= endTimestamp) continue
      if (tradeTime < startTimestamp) return totalBuybackUsd
      if (Number(trade.bid_account_id) !== TREASURY_ACCOUNT_INDEX) continue
      const usdAmount = Number(trade.usd_amount)
      if (!Number.isFinite(usdAmount)) throw new Error(`Lighter buybacks: trade without a usd_amount on ${day}`)
      totalBuybackUsd += usdAmount
    }

    if (!trades.length || !res.next_cursor) return totalBuybackUsd
    url = `${API_BASE}/trades?${query}&cursor=${encodeURIComponent(res.next_cursor)}`
  }

  throw new Error(`Lighter buybacks: market ${BUYBACK_MARKET_INDEX} trades for account ${TREASURY_ACCOUNT_INDEX} do not reach ${day} in ${MAX_TRADE_PAGES} pages`)
}

async function fetchExchangeMetricByMarket(kind: string, symbol: string, startOfDay: number): Promise<number> {
  const response: ExchangeMetricResponse = await fetchURL(
    `${API_BASE}/exchangeMetrics?period=all&kind=${kind}&filter=byMarket&value=${symbol}`
  )
  
  if (!response?.metrics || !Array.isArray(response.metrics)) {
    return 0
  }

  // Find the metric matching the startOfDay timestamp
  const metric = response.metrics.find(m => m.timestamp === startOfDay)
  return metric?.data || 0
}

async function fetchExchangeMetricGlobal(kind: string, startOfDay: number): Promise<number> {
  const response: ExchangeMetricResponse = await fetchURL(
    `${API_BASE}/exchangeMetrics?period=all&kind=${kind}`
  )
  
  if (!response?.metrics || !Array.isArray(response.metrics)) {
    return 0
  }

  // Find the metric matching the startOfDay timestamp
  const metric = response.metrics.find(m => m.timestamp === startOfDay)
  return metric?.data || 0
}

async function getActivePerpMarkets(api: any): Promise<OrderBookDetail[]> {
  const response: OrderBookDetailsResponse = await fetchURL(`${API_BASE}/orderBookDetails`)
  
  if (!response?.order_book_details || !Array.isArray(response.order_book_details)) {
    return []
  }

  // Filter for active perp markets only
  const activePerpMarkets = response.order_book_details.filter(
    market => market.market_type === 'perp' && market.status === 'active'
  )

  api.log('Active perp markets #', activePerpMarkets.length)
  
  return activePerpMarkets
}

async function fetch(options: FetchOptions): Promise<FetchResultV2> {
  // Get all active perp markets
  const markets = await getActivePerpMarkets(options.api)
  
  // Calculate concurrency based on rate limit
  // 3 fee types per market, 200 requests per minute limit
  const concurrency = 1
  const batchSize = concurrency
  const delayBetweenBatches = 60000 / (RATE_LIMIT_PER_MINUTE / 3) * batchSize // milliseconds
  
  let totalMakerFee = 0
  let totalTakerFee = 0
  let totalLiquidationFee = 0
  let processedCount = 0

  // Fetch fees for each market
  await PromisePool.withConcurrency(concurrency)
    .for(markets)
    .process(async (market: OrderBookDetail) => {
      const [makerFee, takerFee, liquidationFee] = await Promise.all([
        fetchExchangeMetricByMarket('maker_fee', market.symbol, options.startOfDay),
        fetchExchangeMetricByMarket('taker_fee', market.symbol, options.startOfDay),
        fetchExchangeMetricByMarket('liquidation_fee', market.symbol, options.startOfDay),
      ])

      totalMakerFee += makerFee
      totalTakerFee += takerFee
      totalLiquidationFee += liquidationFee
      
      processedCount++
      
      // Add delay after each batch to respect rate limits
      if (processedCount % batchSize === 0 && processedCount < markets.length) {
        await new Promise(resolve => setTimeout(resolve, delayBetweenBatches))
      }
    })

  // Fetch global fees once
  const [totalTransferFee, totalWithdrawFee] = await Promise.all([
    fetchExchangeMetricGlobal('transfer_fee', options.startOfDay),
    fetchExchangeMetricGlobal('withdraw_fee', options.startOfDay),
  ])

  const tradingFees = totalMakerFee + totalTakerFee

  // Fetch buybacks from explorer API
  const dailyBuybackUsd = await fetchBuybacks(options.startTimestamp, options.endTimestamp)

  // Create balances
  const dailyFees = options.createBalances()
  const dailyRevenue = options.createBalances()
  const dailyHoldersRevenue = options.createBalances()
  const dailySupplySideRevenue = options.createBalances()

  dailyRevenue.addUSDValue(tradingFees, METRIC.TRADING_FEES)
  dailyRevenue.addUSDValue(totalTransferFee, 'Transfer Fees')
  dailyRevenue.addUSDValue(totalWithdrawFee, METRIC.DEPOSIT_WITHDRAW_FEES)
  // Liquidation fees are not protocol revenue: they are paid to the LLP (insurance fund).
  dailySupplySideRevenue.addUSDValue(totalLiquidationFee, 'Liquidation Fees To LLP')
  dailyFees.addUSDValue(totalLiquidationFee, METRIC.LIQUIDATION_FEES)
  dailyFees.addBalances(dailyRevenue)

  if (dailyBuybackUsd > 0) {
    dailyHoldersRevenue.addUSDValue(dailyBuybackUsd, METRIC.TOKEN_BUY_BACK)
  }

  // Revenue = ProtocolRevenue + HoldersRevenue: whatever is not spent on buybacks stays with the treasury
  const dailyProtocolRevenue = options.createBalances()
  dailyProtocolRevenue.addUSDValue(tradingFees + totalTransferFee + totalWithdrawFee - dailyBuybackUsd, 'Fees To Treasury')

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue,
    dailyHoldersRevenue,
    dailySupplySideRevenue,
  }
}

const methodology = {
  Fees: 'Maker and taker fees paid by traders on the Lighter DEX',
  Revenue: 'Protocol revenue from maker fees, taker fees, transfer fees, and withdraw fees. Liquidation fees are excluded as they go directly to LLP.',
  ProtocolRevenue: 'Revenue kept by the treasury after LIT buybacks. Negative on days when buybacks exceed that day\'s revenue.',
  HoldersRevenue: 'LIT token buybacks from treasury. The protocol uses fees to buy back LIT tokens from the market.',
  SupplySideRevenue: 'Liquidation fees paid to the LLP (Lighter Liquidity Pool / insurance fund).',
}

const breakdownMethodology = {
  Fees: {
    [METRIC.TRADING_FEES]: 'Maker and taker fees from perpetual trading.',
    'Transfer Fees': 'Transfer fees paid by traders on the Lighter DEX',
    [METRIC.DEPOSIT_WITHDRAW_FEES]: 'Withdraw fees paid by traders on the Lighter DEX',
    [METRIC.LIQUIDATION_FEES]: 'Liquidation fees paid by traders on the Lighter DEX',
  },
  Revenue: {
    [METRIC.TRADING_FEES]: 'Maker and taker fees from perpetual trading.',
    'Transfer Fees': 'Transfer fees paid by traders on the Lighter DEX',
    [METRIC.DEPOSIT_WITHDRAW_FEES]: 'Withdraw fees paid by traders on the Lighter DEX',
  },
  ProtocolRevenue: {
    'Fees To Treasury': 'Maker, taker, transfer and withdraw fees minus the LIT buybacks counted under HoldersRevenue.',
  },
  SupplySideRevenue: {
    'Liquidation Fees To LLP': 'Liquidation fees (up to 1% of notional) sent to the LLP / insurance fund.',
  },
  HoldersRevenue: {
    [METRIC.TOKEN_BUY_BACK]:
      'LIT token buybacks from treasury. Buybacks can be tracked at https://app.lighter.xyz/explorer/accounts/0',
  },
}

const adapter: SimpleAdapter = {
  note: "Changes to this adapter's revenue methodology require further approval before merging: a Trueo market depends on this data.",
  version: 1,
  fetch,
  chains: [CHAIN.ZK_LIGHTER],
  start: '2025-06-22',
  methodology,
  breakdownMethodology,
  allowNegativeValue: true, // ProtocolRevenue is negative on days when LIT buybacks exceed that day's revenue
}

export default adapter
