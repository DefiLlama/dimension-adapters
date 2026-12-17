import { FetchOptions, SimpleAdapter } from '../adapters/types'
import { CHAIN } from '../helpers/chains'

// GNSMultiCollatDiamond addresses from https://docs.gains.trade/
const chainConfig: Record<string, { diamond: string; start: string; deadFrom?: string }> = {
  [CHAIN.ARBITRUM]: { diamond: '0xFF162c694eAA571f685030649814282eA457f169', start: '2024-05-17' },
  [CHAIN.POLYGON]: { diamond: '0x209A9A01980377916851af2cA075C2b170452018', start: '2024-05-17' },
  [CHAIN.BASE]: { diamond: '0x6cD5aC19a07518A8092eEFfDA4f1174C72704eeb', start: '2024-09-26' },
  // gTrade dropped ApeChain from its trading-history API, the diamond holds dust and the RPC fails on past blocks since 2026-12-02
  [CHAIN.APECHAIN]: { diamond: '0x2BE5D7058AdBa14Bc38E4A83E94A81f7491b0163', start: '2024-11-19', deadFrom: '2026-12-02' },
  [CHAIN.MEGAETH]: { diamond: '0x2D5B1ba6E2093a5b927Fe5bF8C049B107de31eaF', start: '2026-02-09' },
}

// gTrade Diamond LimitExecuted events (v10, v9 and v8 layouts)
// PendingOrderType: 0=MARKET_OPEN, 1=MARKET_CLOSE, 2=LIMIT_OPEN, 3=STOP_OPEN, 4=TP_CLOSE, 5=SL_CLOSE, 6=LIQ_CLOSE
const ORDER_TYPE_LIQ_CLOSE = 6
const LIMIT_EXECUTED_V10 = 'event LimitExecuted((address user, uint32 index) orderId, address indexed user, uint32 indexed index, uint32 indexed limitIndex, (address user, uint32 index, uint16 pairIndex, uint24 leverage, bool long, bool isOpen, uint8 collateralIndex, uint8 tradeType, uint120 collateralAmount, uint64 openPrice, uint64 tp, uint64 sl, bool isCounterTrade, uint160 positionSizeToken, uint24 __placeholder) t, address triggerCaller, uint8 orderType, uint256 oraclePrice, uint256 marketPrice, uint256 liqPrice, (uint256 priceAfterImpact, int256 priceImpactP, int256 fixedSpreadP, int256 cumulVolPriceImpactP, int256 skewPriceImpactP, uint64 __placeholder) priceImpact, int256 percentProfit, uint256 amountSentToTrader, uint256 collateralPriceUsd, bool exactExecution)'
const LIMIT_EXECUTED_V9 = 'event LimitExecuted((address user, uint32 index) orderId, address indexed user, uint32 indexed index, uint32 indexed limitIndex, (address user, uint32 index, uint16 pairIndex, uint24 leverage, bool long, bool isOpen, uint8 collateralIndex, uint8 tradeType, uint120 collateralAmount, uint64 openPrice, uint64 tp, uint64 sl, uint192 __placeholder) t, address triggerCaller, uint8 orderType, uint256 oraclePrice, uint256 marketPrice, uint256 liqPrice, uint256 priceImpactP, int256 percentProfit, uint256 amountSentToTrader, uint256 collateralPriceUsd, bool exactExecution)'
// v8 layout (@gainsnetwork/sdk 0.2.x)
const LIMIT_EXECUTED_V8 = 'event LimitExecuted((address user, uint32 index) orderId, (address user, uint32 index, uint16 pairIndex, uint24 leverage, bool long, bool isOpen, uint8 collateralIndex, uint8 tradeType, uint120 collateralAmount, uint64 openPrice, uint64 tp, uint64 sl, uint192 __placeholder) t, address indexed triggerCaller, uint8 orderType, uint256 price, uint256 priceImpactP, int256 percentProfit, uint256 amountSentToTrader, uint256 collateralPriceUsd, bool exactExecution)'

const GET_COLLATERALS_ABI = 'function getCollaterals() view returns (tuple(address collateral, bool isActive, uint128 __placeholder, uint128 precision, uint128 precisionDelta)[])'

const fetch = async (options: FetchOptions) => {
  const { diamond } = chainConfig[options.chain]
  const dailyCollateralLiquidated = options.createBalances()
  const dailyLiquidationVolume = options.createBalances()

  const [collaterals, v10Logs, v9Logs, v8Logs] = await Promise.all([
    options.api.call({ target: diamond, abi: GET_COLLATERALS_ABI }),
    options.getLogs({ target: diamond, eventAbi: LIMIT_EXECUTED_V10 }),
    options.getLogs({ target: diamond, eventAbi: LIMIT_EXECUTED_V9 }),
    options.getLogs({ target: diamond, eventAbi: LIMIT_EXECUTED_V8 }),
  ])

  // collateralIndex in gTrade is 1-based
  const precisionByIndex: Record<number, bigint> = {}
  collaterals.forEach((c: any, i: number) => {
    precisionByIndex[i + 1] = BigInt(c.precision)
  })

  for (const log of [...v10Logs, ...v9Logs, ...v8Logs]) {
    if (Number(log.orderType) !== ORDER_TYPE_LIQ_CLOSE) continue

    const colIndex = Number(log.t.collateralIndex)
    const precision = precisionByIndex[colIndex]
    if (!precision) continue

    const colAmount = BigInt(log.t.collateralAmount)
    const colPriceUsd = BigInt(log.collateralPriceUsd) // 8 decimals
    const leverage = BigInt(log.t.leverage) // 3 decimals (e.g. 50000 = 50x)

    // Keep 6 decimal places of USD precision via BigInt before converting to Number
    const collateralUsdMicro = (colAmount * colPriceUsd * 1_000_000n) / (precision * 100_000_000n)
    const volumeUsdMicro = (collateralUsdMicro * leverage) / 1000n

    dailyCollateralLiquidated.addUSDValue(Number(collateralUsdMicro) / 1e6)
    dailyLiquidationVolume.addUSDValue(Number(volumeUsdMicro) / 1e6)
  }

  return { dailyCollateralLiquidated, dailyLiquidationVolume }
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  methodology: {
    CollateralLiquidated: 'Total USD value of trader collateral liquidated in Gains Network LimitExecuted events with orderType = LIQ_CLOSE (6), priced using the event collateralPriceUsd.',
    LiquidationVolume: 'Total USD notional position size (collateral * leverage) liquidated in Gains Network LimitExecuted events with orderType = LIQ_CLOSE (6).',
  },
}

export default adapter
