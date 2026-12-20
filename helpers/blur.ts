import { Interface, zeroPadValue } from "ethers"
import ADDRESSES from "./coreAssets.json"
import { FetchOptions } from "../adapters/types"

export const BLUR_V1 = "0x000000000000Ad05Ccc4F10045630fb830B95127" // Blur v1, BlurExchange proxy (https://etherscan.io/address/0x000000000000Ad05Ccc4F10045630fb830B95127)
export const BLUR_V2 = "0xb2ecfe4e4d61f8790bbb9de2d1259b9e2410cea5" // Blur v2, BlurExchangeV2 proxy (https://etherscan.io/address/0xb2ecfe4e4d61f8790bbb9de2d1259b9e2410cea5)
export const BLUR_POOL = "0x0000000000a39bb272e79075ade125fd351887ac" //  ETH deposited 1:1 into Blur (https://etherscan.io/address/0x0000000000a39bb272e79075ade125fd351887ac)
export const BLUR_SEAPORT_ZONE = "0x0000000000d80cfcb8dfcd8b2c4fd9c813482938" // Zone set on Blur listings placed through Seaport (https://etherscan.io/address/0x0000000000d80cfcb8dfcd8b2c4fd9c813482938)
export const SEAPORT = { // Seaport deployments (https://github.com/ProjectOpenSea/seaport#deployments)
  "v1.1": "0x00000000006c3852cbEf3e08E8dF289169EdE581",
  "v1.4": "0x00000000000001ad428e4906aE43D8F9852d0dD6",
  "v1.5": "0x00000000000000adc04c56bf30ac9d3c0aaf14dc",
  "v1.6": "0x0000000000000068F116a894984e2DB1123eB395",
}

export const blurAbis = {
  "OrdersMatched": "event OrdersMatched(address indexed maker, address indexed taker, (address trader, uint8 side, address matchingPolicy, address collection, uint256 tokenId, uint256 amount, address paymentToken, uint256 price, uint256 listingTime, uint256 expirationTime, (uint16 rate, address recipient)[] fees, uint256 salt, bytes extraParams) sell, bytes32 sellHash, (address trader, uint8 side, address matchingPolicy, address collection, uint256 tokenId, uint256 amount, address paymentToken, uint256 price, uint256 listingTime, uint256 expirationTime, (uint16 rate, address recipient)[] fees, uint256 salt, bytes extraParams) buy, bytes32 buyHash)",
  "OrderFulfilled": "event OrderFulfilled(bytes32 orderHash, address indexed offerer, address indexed zone, address recipient, (uint8 itemType, address token, uint256 identifier, uint256 amount)[] offer, (uint8 itemType, address token, uint256 identifier, uint256 amount, address recipient)[] consideration)",
  "Execution": "event Execution((address trader, uint256 id, uint256 amount, address collection, uint8 assetType) transfer, bytes32 orderHash, uint256 listingIndex, uint256 price, (address recipient, uint16 rate) makerFee, ((address recipient, uint16 rate) protocolFee, (address recipient, uint16 rate) takerFee) fees, uint8 orderType)",
  "Execution721Packed": "event Execution721Packed(bytes32 orderHash, uint256 tokenIdListingIndexTrader, uint256 collectionPriceSide)",
  "Execution721MakerFeePacked": "event Execution721MakerFeePacked(bytes32 orderHash, uint256 tokenIdListingIndexTrader, uint256 collectionPriceSide, uint256 makerFeeRecipientRate)",
  "Execution721TakerFeePacked": "event Execution721TakerFeePacked(bytes32 orderHash, uint256 tokenIdListingIndexTrader, uint256 collectionPriceSide, uint256 takerFeeRecipientRate)",
}

export const unpackPrice = (packedPrice: any): bigint => {
  return (BigInt(packedPrice) >> 160n) & ((1n << 88n) - 1n)
}

export const unpackFeeRate = (packedFeeRate: any): bigint => {
  return BigInt(packedFeeRate) >> 160n;
}

const ETH_LIKE_TOKENS = new Set([ADDRESSES.null, ADDRESSES.ethereum.WETH, BLUR_POOL].map(a => a.toLowerCase()))
export const toAsset = (token: string) => ETH_LIKE_TOKENS.has(token.toLowerCase()) ? ADDRESSES.null : token

export const isFungible = (item: any) => Number(item.itemType) < 2 // NATIVE or ERC20

// Accepted bid (the offerer gives ERC20 in exchange for an NFT)
export const isOfferFill = (log: any) => log.offer.length > 0 && log.offer.every((i: any) => Number(i.itemType) === 1) && log.consideration.some((i: any) => !isFungible(i))

export const getBlurSeaportLogs = async (getLogs: FetchOptions["getLogs"]) => {
  const logs = await getLogs({
    targets: Object.values(SEAPORT),
    eventAbi: blurAbis.OrderFulfilled,
    topics: [new Interface([blurAbis.OrderFulfilled]).getEvent("OrderFulfilled")!.topicHash, null, zeroPadValue(BLUR_SEAPORT_ZONE, 32)] // [OrderFulfilled, any offerer, Blur zone]
  })
  return logs.filter((log: any) => log.zone.toLowerCase() === BLUR_SEAPORT_ZONE)
}
