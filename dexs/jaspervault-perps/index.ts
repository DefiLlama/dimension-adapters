import { formatUnits } from "ethers"
import { FetchOptions, SimpleAdapter } from "../../adapters/types"
import { CHAIN } from "../../helpers/chains"
import { JVUSD, logs, orderInfo } from "../../helpers/jaspervault"

const execution = "(uint256 premiumAmount, uint256 freePremiumAmount, uint256 acctulyQuantity, uint256 strikePrice, uint256 lockPrice, uint256 slippage, uint256 marginLocked, uint256 strikeAmount, uint256 lockAmount, uint256 platformFee, uint256 entryPrice)"
const openEvent = `event CreatePerpsOrder(uint64 _orderID, ${orderInfo} _info, ${execution} _result)`
const increaseEvent = `event HandlePerpsSizeChangeV5((${orderInfo} _info, uint64 orderID) _orderInfo, ${execution} _result)`
const closeEvent = `event LiquidatePerps((uint8 _orderType, uint64 _orderID, uint8 _type, uint64 _index, bytes[] lockAssetPricData, bytes[] strikeAssetPriceData) _params, (uint64 orderID, uint256 fundingFeeRate, uint256 timestamp, address fundingFeeAsset, bytes32 fundingFeeHash, bytes fundingFeeSignature, uint256 fundingFeeAmount) _fundingFee, (uint64 orderID, uint64 nonce, uint256 slippage, uint256 expireTime, uint256 liquidatePrice, uint256 closeSizeRate, bytes liquidateSignature) _liquidateRequest, ((uint64 orderID, uint256 fundingFeeRate, uint256 timestamp, address fundingFeeAsset, bytes32 fundingFeeHash, bytes fundingFeeSignature, uint256 fundingFeeAmount) fundingFee, uint256 amount, uint256 lockAssetPrice, uint256 strikeAssetPrice, uint256 slipage, address permiumAsset, bool isClosePosition, bool isLoss, uint8 orderType, uint256 nowAmount, address recipient, uint256 platformFeeAmount, address holderOwner, (uint64 nonce, address positionAsset, uint256 nowCloseRate, uint256 originLockAssetAmount, uint256 nowLockAmount, uint256 originPositionAmount, uint256 nowPositionAmount, uint256 orderStartTime, uint256 optionEarnAmount) statusData, uint256 closeSeizeRate, uint256 quantity) _result, ((uint8 _orderType, uint64 _orderID, uint8 _type, uint64 _index, bytes[] lockAssetPricData, bytes[] strikeAssetPriceData) _params, (uint64 orderID, uint256 offerID, address underlyingAsset, address premiumAsset, uint256 premiumAmount, uint256 freePremiumAmount, uint256 expirationDate, uint8 optionType, uint8 status, uint64 productType, uint64 hedgeOrderID, uint256 lockAmount, uint256 strikeAmount)[] _optionDataList, uint256 lockAssetPrice, uint256 strikeAssetPrice, (uint64 nonce, address positionAsset, uint256 nowCloseRate, uint256 originLockAssetAmount, uint256 nowLockAmount, uint256 originPositionAmount, uint256 nowPositionAmount, uint256 orderStartTime, uint256 optionEarnAmount) _statusData) _optionResult)`
const reasonEvent = "event SetperpsLiquidateMetaData(uint256 orderId, uint8 kind, string metadata)"

// Jasper order execution, settlement and V5 close metadata emitters.
const orders = "0x39c17a287a9cbfd49e54d6165691e47eac6aec2a"
const settlement = "0x1263e05d00d0881510664b7c42ca9ef235aef4bf"
const reasons = "0x2fcfc7c6a59f12c1f44ba0d993555ad56eea522b"
const userReasons = new Set(["manual_close", "reverse_order_close", "tp_triggered", "sl_triggered"])
const unit = 10n ** 18n

async function fetch(options: FetchOptions) {
  const dailyVolume = options.createBalances()
  let total = 0n
  for (const abi of [openEvent, increaseEvent]) {
    for (const { args } of await logs(options, orders, abi)) {
      const info = args._info ?? args._orderInfo._info
      if (info.premiumSign.premiumAsset.toLowerCase() !== JVUSD || info.holder === info.writer) continue
      total += BigInt(args._result.acctulyQuantity) * BigInt(args._result.entryPrice)
    }
  }

  // A settlement event can be a user exit or a forced liquidation.
  // Match by transaction AND order so batched exits cannot share a reason.
  const closeReasons = new Map<string, string>()
  for (const { transactionHash, args } of await logs(options, reasons, reasonEvent)) {
    const key = transactionHash + "/" + args.orderId
    if (closeReasons.has(key)) throw new Error("Ambiguous Jasper close reason")
    closeReasons.set(key, JSON.parse(args.metadata).reason)
  }
  for (const { transactionHash, args } of await logs(options, settlement, closeEvent)) {
    const result = args._result
    if (result.permiumAsset.toLowerCase() !== JVUSD) continue
    const reason = closeReasons.get(transactionHash + "/" + args._params._orderID)
    if (!reason || !userReasons.has(reason)) continue

    // Invert the execution slippage in the settlement price. Both fields use 18 decimals.
    const short = Number(result.orderType) === 1
    const price = BigInt(short ? result.strikeAssetPrice : result.lockAssetPrice)
    const slip = BigInt(result.slipage)
    const executionPrice = price * unit / (short ? unit - slip : unit + slip)
    total += BigInt(result.quantity) * executionPrice
  }
  dailyVolume.addUSDValue(Number(formatUnits(total, 36)))
  return { dailyVolume }
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  chains: [CHAIN.JASPERVAULT],
  fetch,
  methodology: {
    Volume: "Single-sided executed quantity times fill price for JVUSD perpetual opens, increases and user-attributed exits including stop-loss and take-profit. Excludes forced and unattributed closes. One JVUSD is valued at one USD.",
  },
}
export default adapter
