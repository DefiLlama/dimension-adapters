import { FetchOptions } from "../adapters/types"

// Jasper Vault's settlement token on the Jasper chain (55531); demo markets settle in a different token.
export const JVUSD = "0x9f0d236f71a093737070c4c0ebf05f5809ed14b8"
export const orderInfo = "(address holder, address writer, address recipient, uint256 quantity, uint256 settingsIndex, uint256 productTypeIndex, uint256 oracleIndex, address nftFreeOption, (uint256 id, uint256 chainId, uint64 productType, address optionAsset, uint256 strikePrice, address strikeAsset, uint256 strikeAmount, address lockAsset, uint256 lockAmount, uint256 expireDate, uint256 lockDate, uint8 optionType, address premiumAsset, uint256 premiumFee, uint256 timestamp, bytes[] oracleSign) premiumSign, uint8 optionSourceType, bool liquidationToEOA, uint256 offerID)"

// rpc.jaspervault.io caps eth_getLogs at 10,000 blocks per request.
export function getJasperLogs(options: FetchOptions, target: string, eventAbi: string) {
  return options.getLogs({ target, eventAbi, maxBlockRange: 9000 })
}

// 2026-12-22 exploit: $1-strike BTC protection calls bought at 56% of fair value and closed seconds later at full value
const EXPLOITS = [{
  fromOrder: 37593,
  toOrder: 37663,
  recipients: new Set([
    "0x54a9e3ede48f6f826319b277d2daddf85feed4c0",
    "0x71fb8cacef2d935e2b06c59c410f0e66400fad9c",
    "0xb476b3e811ea7342dcae0c861967f6485adadb9f",
    "0xd00fcd0700b5dcbd561a98915bbe451f991b6415",
  ]),
}]

export function isExploitOrder(orderId: bigint, recipient: string) {
  return EXPLOITS.some(({ fromOrder, toOrder, recipients }) =>
    Number(orderId) >= fromOrder && Number(orderId) <= toOrder && recipients.has(recipient.toLowerCase()))
}
