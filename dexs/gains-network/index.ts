import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";

// GNSMultiCollatDiamond per chain (Gains docs, same addresses as open-interest/gains-network.ts)
const chainConfig: Record<string, { diamond: string; start: string; deadFrom?: string }> = {
  [CHAIN.ARBITRUM]: { diamond: "0xFF162c694eAA571f685030649814282eA457f169", start: "2024-05-17" },
  [CHAIN.POLYGON]: { diamond: "0x209A9A01980377916851af2cA075C2b170452018", start: "2024-05-17" },
  [CHAIN.BASE]: { diamond: "0x6cD5aC19a07518A8092eEFfDA4f1174C72704eeb", start: "2024-09-26" },
  // gTrade dropped ApeChain from its trading-history API, the diamond holds dust and the RPC fails on past blocks since 2026-12-02
  [CHAIN.APECHAIN]: { diamond: "0x2BE5D7058AdBa14Bc38E4A83E94A81f7491b0163", start: "2024-11-19", deadFrom: "2026-12-02" },
  [CHAIN.MEGAETH]: { diamond: "0x2D5B1ba6E2093a5b927Fe5bF8C049B107de31eaF", start: "2026-02-09" },
};

// Event layouts changed at each diamond upgrade (v8, v9, v10). Each layout has its own topic0,
// so all of them are read on every window without double counting. ABIs from the
// GNSMultiCollatDiamond factory of @gainsnetwork/sdk (0.2.x for v8 and v9, 1.8.x for v10).

// v10
const IMPACT = "(uint256 positionSizeToken, int256 fixedSpreadP, int256 cumulVolPriceImpactP, int256 skewPriceImpactP, int256 totalPriceImpactP, uint64 priceAfterImpact) priceImpact";
const TRADE = "(address user, uint32 index, uint16 pairIndex, uint24 leverage, bool long, bool isOpen, uint8 collateralIndex, uint8 tradeType, uint120 collateralAmount, uint64 openPrice, uint64 tp, uint64 sl, bool isCounterTrade, uint160 positionSizeToken, uint24 __placeholder) t";
const EVENTS = {
  limit: `event LimitExecuted((address user, uint32 index) orderId, address indexed user, uint32 indexed index, uint32 indexed limitIndex, ${TRADE}, address triggerCaller, uint8 orderType, uint256 oraclePrice, uint256 marketPrice, uint256 liqPrice, ${IMPACT}, int256 percentProfit, uint256 amountSentToTrader, uint256 collateralPriceUsd, bool exactExecution)`,
  market: `event MarketExecuted((address user, uint32 index) orderId, address indexed user, uint32 indexed index, ${TRADE}, bool open, uint256 oraclePrice, uint256 marketPrice, uint256 liqPrice, ${IMPACT}, int256 percentProfit, uint256 amountSentToTrader, uint256 collateralPriceUsd)`,
  increase: `event PositionSizeIncreaseExecuted((address user, uint32 index) orderId, uint8 cancelReason, uint8 indexed collateralIndex, address indexed trader, uint256 pairIndex, uint256 indexed index, bool long, uint256 oraclePrice, uint256 collateralPriceUsd, uint256 collateralDelta, uint256 leverageDelta, (uint256 positionSizeCollateralDelta, uint256 existingPositionSizeCollateral, uint256 newPositionSizeCollateral, uint256 newCollateralAmount, uint256 newLeverage, ${IMPACT}, int256 existingPnlCollateral, uint256 oldPosSizePlusPnlCollateral, uint256 newOpenPrice, uint256 openingFeesCollateral, uint256 existingLiqPrice, uint256 newLiqPrice, bool isCounterTradeValidated, uint256 exceedingPositionSizeCollateral, uint256 counterTradeCollateralToReturn, uint256 newEffectiveLeverage) vals)`,
  decrease: `event PositionSizeDecreaseExecuted((address user, uint32 index) orderId, uint8 cancelReason, uint8 indexed collateralIndex, address indexed trader, uint256 pairIndex, uint256 indexed index, bool long, uint256 oraclePrice, uint256 collateralPriceUsd, uint256 collateralDelta, uint256 leverageDelta, (bool isLeverageUpdate, uint256 positionSizeCollateralDelta, uint256 existingPositionSizeCollateral, uint256 existingLiqPrice, uint256 newLiqPrice, ${IMPACT}, int256 existingPnlPercent, int256 partialRawPnlCollateral, int256 partialNetPnlCollateral, int256 pnlToRealizeCollateral, uint256 closingFeeCollateral, uint256 totalAvailableCollateralInDiamond, int256 availableCollateralInDiamond, int256 collateralSentToTrader, uint120 newCollateralAmount, uint24 newLeverage) vals)`,
};

// v9
const V9_TRADE = "(address user, uint32 index, uint16 pairIndex, uint24 leverage, bool long, bool isOpen, uint8 collateralIndex, uint8 tradeType, uint120 collateralAmount, uint64 openPrice, uint64 tp, uint64 sl, uint192 __placeholder) t";
const V9_EVENTS = {
  limit: `event LimitExecuted((address user, uint32 index) orderId, address indexed user, uint32 indexed index, uint32 indexed limitIndex, ${V9_TRADE}, address triggerCaller, uint8 orderType, uint256 oraclePrice, uint256 marketPrice, uint256 liqPrice, uint256 priceImpactP, int256 percentProfit, uint256 amountSentToTrader, uint256 collateralPriceUsd, bool exactExecution)`,
  market: `event MarketExecuted((address user, uint32 index) orderId, address indexed user, uint32 indexed index, ${V9_TRADE}, bool open, uint256 oraclePrice, uint256 marketPrice, uint256 liqPrice, uint256 priceImpactP, int256 percentProfit, uint256 amountSentToTrader, uint256 collateralPriceUsd)`,
  increase: "event PositionSizeIncreaseExecuted((address user, uint32 index) orderId, uint8 cancelReason, uint8 indexed collateralIndex, address indexed trader, uint256 pairIndex, uint256 indexed index, bool long, uint256 oraclePrice, uint256 collateralPriceUsd, uint256 collateralDelta, uint256 leverageDelta, (uint256 positionSizeCollateralDelta, uint256 existingPositionSizeCollateral, uint256 newPositionSizeCollateral, uint256 newCollateralAmount, uint256 newLeverage, uint256 priceAfterImpact, int256 existingPnlCollateral, uint256 oldPosSizePlusPnlCollateral, uint256 newOpenPrice, uint256 borrowingFeeCollateral, uint256 openingFeesCollateral, uint256 existingLiqPrice, uint256 newLiqPrice) vals)",
  decrease: "event PositionSizeDecreaseExecuted((address user, uint32 index) orderId, uint8 cancelReason, uint8 indexed collateralIndex, address indexed trader, uint256 pairIndex, uint256 indexed index, bool long, uint256 oraclePrice, uint256 collateralPriceUsd, uint256 collateralDelta, uint256 leverageDelta, (uint256 positionSizeCollateralDelta, uint256 existingPositionSizeCollateral, uint256 existingLiqPrice, uint256 priceAfterImpact, int256 existingPnlCollateral, uint256 borrowingFeeCollateral, uint256 closingFeeCollateral, int256 availableCollateralInDiamond, int256 collateralSentToTrader, uint120 newCollateralAmount, uint24 newLeverage) vals)",
};

// v8: no partial increase/decrease yet
const V8_EVENTS = [
  `event LimitExecuted((address user, uint32 index) orderId, ${V9_TRADE}, address indexed triggerCaller, uint8 orderType, uint256 price, uint256 priceImpactP, int256 percentProfit, uint256 amountSentToTrader, uint256 collateralPriceUsd, bool exactExecution)`,
  `event MarketExecuted((address user, uint32 index) orderId, ${V9_TRADE}, bool open, uint64 price, uint256 priceImpactP, int256 percentProfit, uint256 amountSentToTrader, uint256 collateralPriceUsd)`,
];

// Position size in USD: collateral (collateral precision) x leverage (1e3) x collateralPriceUsd (1e8).
// Liquidations are kept, as in gTrade's own volume figure. Leverage updates (also emitted as a
// decrease with isLeverageUpdate) and cancelled partials (cancelReason != 0) move no notional.
const fetch = async (options: FetchOptions) => {
  const target = chainConfig[options.chain].diamond;
  const precisions: string[] = (await options.api.call({ target, abi: "function getCollaterals() view returns ((address collateral, bool isActive, uint88 __placeholder, uint128 precision, uint128 precisionDelta)[])" }))
    .map((c: any) => c.precision);
  const getLogs = (eventAbis: string[]) => Promise.all(eventAbis.map((eventAbi) => options.getLogs({ target, eventAbi }))).then((l) => l.flat());
  const [openCloseLogs, partialLogs] = await Promise.all([
    getLogs([EVENTS.limit, EVENTS.market, V9_EVENTS.limit, V9_EVENTS.market, ...V8_EVENTS]),
    getLogs([EVENTS.increase, EVENTS.decrease, V9_EVENTS.increase, V9_EVENTS.decrease]),
  ]);
  const usd = (sizeCollateral: bigint, collateralIndex: any, price: any) =>
    Number(sizeCollateral * BigInt(price) / BigInt(precisions[Number(collateralIndex) - 1])) / 1e8;

  let dailyVolume = 0;
  for (const e of openCloseLogs)
    dailyVolume += usd(BigInt(e.t.collateralAmount) * BigInt(e.t.leverage) / 1000n, e.t.collateralIndex, e.collateralPriceUsd);
  for (const e of partialLogs) {
    if (Number(e.cancelReason) !== 0 || e.vals.isLeverageUpdate) continue;
    dailyVolume += usd(BigInt(e.vals.positionSizeCollateralDelta), e.collateralIndex, e.collateralPriceUsd);
  }
  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  methodology: {
    Volume: "Position size (collateral x leverage, valued at the execution collateral price) of every gTrade market and limit open and close and every partial increase or decrease, read from the gTrade diamond on each chain. Liquidations are included, as in gTrade's own volume figure.",
  },
};

export default adapter;
