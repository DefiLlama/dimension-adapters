import { FetchOptions } from "../adapters/types"

// Production settlement unit on Jasper (55531). The demo market uses a different token.
export const JVUSD = "0x9f0d236f71a093737070c4c0ebf05f5809ed14b8"
export const orderInfo = "(address holder, address writer, address recipient, uint256 quantity, uint256 settingsIndex, uint256 productTypeIndex, uint256 oracleIndex, address nftFreeOption, (uint256 id, uint256 chainId, uint64 productType, address optionAsset, uint256 strikePrice, address strikeAsset, uint256 strikeAmount, address lockAsset, uint256 lockAmount, uint256 expireDate, uint256 lockDate, uint8 optionType, address premiumAsset, uint256 premiumFee, uint256 timestamp, bytes[] oracleSign) premiumSign, uint8 optionSourceType, bool liquidationToEOA, uint256 offerID)"

// Jasper limits eth_getLogs to 10,000 blocks per request.
export function logs(options: FetchOptions, target: string, eventAbi: string) {
  return options.getLogs({ target, eventAbi, onlyArgs: false, maxBlockRange: 9000 })
}
