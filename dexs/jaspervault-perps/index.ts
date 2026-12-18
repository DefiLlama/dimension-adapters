import { FetchOptions, SimpleAdapter } from "../../adapters/types"
import { CHAIN } from "../../helpers/chains"
import { JVUSD, getJasperLogs } from "../../helpers/jaspervault"

const orderInfo = "(address holder, address writer, address recipient, uint256 quantity, uint256 settingsIndex, uint256 productTypeIndex, uint256 oracleIndex, address nftFreeOption, (uint256 id, uint256 chainId, uint64 productType, address optionAsset, uint256 strikePrice, address strikeAsset, uint256 strikeAmount, address lockAsset, uint256 lockAmount, uint256 expireDate, uint256 lockDate, uint8 optionType, address premiumAsset, uint256 premiumFee, uint256 timestamp, bytes[] oracleSign) premiumSign, uint8 optionSourceType, bool liquidationToEOA, uint256 offerID)"
const execution = "(uint256 premiumAmount, uint256 freePremiumAmount, uint256 acctulyQuantity, uint256 strikePrice, uint256 lockPrice, uint256 slippage, uint256 marginLocked, uint256 strikeAmount, uint256 lockAmount, uint256 platformFee, uint256 entryPrice)"
const openEvent = `event CreatePerpsOrder(uint64 _orderID, ${orderInfo} _info, ${execution} _result)`
const increaseEvent = `event HandlePerpsSizeChangeV5((${orderInfo} _info, uint64 orderID) _orderInfo, ${execution} _result)`
const closeEvent = `event LiquidatePerps((uint8 _orderType, uint64 _orderID, uint8 _type, uint64 _index, bytes[] lockAssetPricData, bytes[] strikeAssetPriceData) _params, (uint64 orderID, uint256 fundingFeeRate, uint256 timestamp, address fundingFeeAsset, bytes32 fundingFeeHash, bytes fundingFeeSignature, uint256 fundingFeeAmount) _fundingFee, (uint64 orderID, uint64 nonce, uint256 slippage, uint256 expireTime, uint256 liquidatePrice, uint256 closeSizeRate, bytes liquidateSignature) _liquidateRequest, ((uint64 orderID, uint256 fundingFeeRate, uint256 timestamp, address fundingFeeAsset, bytes32 fundingFeeHash, bytes fundingFeeSignature, uint256 fundingFeeAmount) fundingFee, uint256 amount, uint256 lockAssetPrice, uint256 strikeAssetPrice, uint256 slipage, address permiumAsset, bool isClosePosition, bool isLoss, uint8 orderType, uint256 nowAmount, address recipient, uint256 platformFeeAmount, address holderOwner, (uint64 nonce, address positionAsset, uint256 nowCloseRate, uint256 originLockAssetAmount, uint256 nowLockAmount, uint256 originPositionAmount, uint256 nowPositionAmount, uint256 orderStartTime, uint256 optionEarnAmount) statusData, uint256 closeSeizeRate, uint256 quantity) _result, ((uint8 _orderType, uint64 _orderID, uint8 _type, uint64 _index, bytes[] lockAssetPricData, bytes[] strikeAssetPriceData) _params, (uint64 orderID, uint256 offerID, address underlyingAsset, address premiumAsset, uint256 premiumAmount, uint256 freePremiumAmount, uint256 expirationDate, uint8 optionType, uint8 status, uint64 productType, uint64 hedgeOrderID, uint256 lockAmount, uint256 strikeAmount)[] _optionDataList, uint256 lockAssetPrice, uint256 strikeAssetPrice, (uint64 nonce, address positionAsset, uint256 nowCloseRate, uint256 originLockAssetAmount, uint256 nowLockAmount, uint256 originPositionAmount, uint256 nowPositionAmount, uint256 orderStartTime, uint256 optionEarnAmount) _statusData) _optionResult)`

// Jasper perps order executor and settlement contracts.
const orders = "0x39c17a287a9cbfd49e54d6165691e47eac6aec2a"
const settlement = "0x1263e05d00d0881510664b7c42ca9ef235aef4bf"

async function fetch(options: FetchOptions) {
  const dailyVolume = options.createBalances()
  let volume = 0n

  for (const eventAbi of [openEvent, increaseEvent]) {
    for (const { _info, _orderInfo, _result } of await getJasperLogs(options, orders, eventAbi)) {
      const info = _info ?? _orderInfo._info
      if (info.premiumSign.premiumAsset.toLowerCase() !== JVUSD) continue
      volume += BigInt(_result.acctulyQuantity) * BigInt(_result.entryPrice)
    }
  }

  for (const { _result } of await getJasperLogs(options, settlement, closeEvent)) {
    if (_result.permiumAsset.toLowerCase() !== JVUSD) continue
    const underlyingPrice = Number(_result.orderType) === 1 ? _result.strikeAssetPrice : _result.lockAssetPrice
    volume += BigInt(_result.quantity) * BigInt(underlyingPrice)
  }

  // quantity and price both have 18 decimals
  dailyVolume.addUSDValue(Number(volume) / 1e36)
  return { dailyVolume }
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.JASPERVAULT],
  start: "2026-11-14",
  methodology: {
    Volume: "Perpetual opens, size increases and closes (liquidations included) settled in JVUSD, each counted once at filled quantity times execution price. Demo markets settle in another token and are excluded. One JVUSD is valued at one USD.",
  },
}

export default adapter
