import { Interface, zeroPadValue } from "ethers"
import ADDRESSES from "../../helpers/coreAssets.json"
import { FetchOptions, SimpleAdapter } from "../../adapters/types"
import { CHAIN } from "../../helpers/chains"
import { METRIC } from "../../helpers/metrics";

const BLUR_V1 = "0x000000000000Ad05Ccc4F10045630fb830B95127" // Blur v1, BlurExchange proxy (https://etherscan.io/address/0x000000000000Ad05Ccc4F10045630fb830B95127)
const BLUR_V2 = "0xb2ecfe4e4d61f8790bbb9de2d1259b9e2410cea5" // Blur v2, BlurExchangeV2 proxy (https://etherscan.io/address/0xb2ecfe4e4d61f8790bbb9de2d1259b9e2410cea5)
const BLUR_POOL = "0x0000000000a39bb272e79075ade125fd351887ac" //  ETH deposited 1:1 into Blur (https://etherscan.io/address/0x0000000000a39bb272e79075ade125fd351887ac)
const BLUR_SEAPORT_ZONE = "0x0000000000d80cfcb8dfcd8b2c4fd9c813482938" // Zone set on Blur listings placed through Seaport (https://etherscan.io/address/0x0000000000d80cfcb8dfcd8b2c4fd9c813482938)
const SEAPORT = { // Seaport deployments (https://github.com/ProjectOpenSea/seaport#deployments)
  "v1.1": "0x00000000006c3852cbEf3e08E8dF289169EdE581",
  "v1.4": "0x00000000000001ad428e4906aE43D8F9852d0dD6",
  "v1.5": "0x00000000000000adc04c56bf30ac9d3c0aaf14dc",
  "v1.6": "0x0000000000000068F116a894984e2DB1123eB395",
}

const LABEL_CREATOR_FEES_TO_CREATORS = 'Creator Fees To Creators'
const LABEL_PROTOCOL_FEES_TO_BLUR = 'Protocol Fees To Blur'

const abis = {
  "OrdersMatched": "event OrdersMatched(address indexed maker, address indexed taker, (address trader, uint8 side, address matchingPolicy, address collection, uint256 tokenId, uint256 amount, address paymentToken, uint256 price, uint256 listingTime, uint256 expirationTime, (uint16 rate, address recipient)[] fees, uint256 salt, bytes extraParams) sell, bytes32 sellHash, (address trader, uint8 side, address matchingPolicy, address collection, uint256 tokenId, uint256 amount, address paymentToken, uint256 price, uint256 listingTime, uint256 expirationTime, (uint16 rate, address recipient)[] fees, uint256 salt, bytes extraParams) buy, bytes32 buyHash)",
  "OrderFulfilled": "event OrderFulfilled(bytes32 orderHash, address indexed offerer, address indexed zone, address recipient, (uint8 itemType, address token, uint256 identifier, uint256 amount)[] offer, (uint8 itemType, address token, uint256 identifier, uint256 amount, address recipient)[] consideration)",
  "Execution": "event Execution((address trader, uint256 id, uint256 amount, address collection, uint8 assetType) transfer, bytes32 orderHash, uint256 listingIndex, uint256 price, (address recipient, uint16 rate) makerFee, ((address recipient, uint16 rate) protocolFee, (address recipient, uint16 rate) takerFee) fees, uint8 orderType)",
  "Execution721MakerFeePacked": "event Execution721MakerFeePacked(bytes32 orderHash, uint256 tokenIdListingIndexTrader, uint256 collectionPriceSide, uint256 makerFeeRecipientRate)",
  "Execution721TakerFeePacked": "event Execution721TakerFeePacked(bytes32 orderHash, uint256 tokenIdListingIndexTrader, uint256 collectionPriceSide, uint256 takerFeeRecipientRate)",
}

const unpackPrice = (packedValue: any): bigint => {
  return (BigInt(packedValue) >> 160n) & ((1n << 88n) - 1n)
}

const unpackFeeRate = (packedValue: any): bigint => {
  return BigInt(packedValue) >> 160n;
}

const feeAmount = (price: any, rate: any): bigint => {
  return BigInt(price) * BigInt(rate) / 10000n
}

const ETH_LIKE_TOKENS = new Set([ADDRESSES.null, ADDRESSES.ethereum.WETH, BLUR_POOL].map(a => a.toLowerCase()))
const toAsset = (token: string) => ETH_LIKE_TOKENS.has(token.toLowerCase()) ? ADDRESSES.null : token

type CreateBalances = FetchOptions["createBalances"]

// Fees collected by Blur V1; Blur V1 did not charge protocol fees.
// Note:
// - v1 was upgraded to 0x983e96c26782a8db500a6fb8ab47a52e1b44862d at block 16643555 (https://etherscan.io/tx/0xd31c7e6c4568eaaeb1d17af3fbb8f038a6cf838eb0b5f65018e0d9bbae9514a0)
// - before that block, `buy.fees` were not charged
// - after that block, `buy.fees` were charged, totalling ~1 wei over 183 trades (Dune)
// - hence this function only reads `sell.fees` for simplicity.
const getBlurV1Fees = (createBalances: CreateBalances, logs: any[]) => {
  const creatorFees = createBalances()
  logs.forEach((log: any) => {
    log.sell.fees.forEach((fee: any) => creatorFees.add(toAsset(log.sell.paymentToken), feeAmount(log.buy.price, fee.rate)))
  })
  return { creatorFees }
}

// Fees collected on Blur listings filled by Seaport
const getBlurSeaportFees = (createBalances: CreateBalances, logs: any[]) => {
  const isFungible = (item: any) => Number(item.itemType) < 2 // NATIVE or ERC20
  const creatorFees = createBalances()
  logs.forEach((log: any) => {
    if (log.zone.toLowerCase() !== BLUR_SEAPORT_ZONE) return
    const recipients = log.consideration.filter(isFungible) // exclude NFTs (ERC721 and ERC1155)
    if (!recipients.length) return
    const biggestValue = recipients.reduce((a: any, b: any) => a.amount > b.amount ? a : b)
    const isOfferFill = log.offer.length > 0 && log.offer.every((i: any) => Number(i.itemType) === 1) && log.consideration.some((i: any) => !isFungible(i))
    recipients.forEach((item: any) => {
      const isSellerProceeds = !isOfferFill && item.recipient === biggestValue.recipient // this is sent to the NFT owner, doesn't include fees
      const isFulfillerProceeds = item.recipient.toLowerCase() === log.recipient.toLowerCase() // the fulfiller's own proceeds, e.g. a private sale matched as an offer
      if (isSellerProceeds || isFulfillerProceeds) return
      // NOTE: Seaport allows fulfillers to append extra payments (e.g. tips), but none ever were on Blur-zone fills
      // through to 2026-11 (all 61,560 fills were checked on Dune at the time this code was written). Hence, they are not handled.
      creatorFees.add(toAsset(item.token), item.amount)
    })
  })
  return { creatorFees }
}

// Fees collected by Blur V2
const getBlurV2Fees = (createBalances: CreateBalances, executionLogs: any[], makerFeePackedLogs: any[], takerFeePackedLogs: any[]) => {
  const creatorFees = createBalances()
  const protocolFees = createBalances()
  executionLogs.forEach((log: any) => {
    creatorFees.add(ADDRESSES.null, feeAmount(log.price, log.makerFee.rate) + feeAmount(log.price, log.fees.takerFee.rate))
    protocolFees.add(ADDRESSES.null, feeAmount(log.price, log.fees.protocolFee.rate))
  })
  makerFeePackedLogs.forEach((log: any) => {
    creatorFees.add(ADDRESSES.null, feeAmount(unpackPrice(log.collectionPriceSide), unpackFeeRate(log.makerFeeRecipientRate)))
  })
  takerFeePackedLogs.forEach((log: any) => {
    creatorFees.add(ADDRESSES.null, feeAmount(unpackPrice(log.collectionPriceSide), unpackFeeRate(log.takerFeeRecipientRate)))
  })
  return { creatorFees, protocolFees }
}

const fetch = async (options: FetchOptions) => {
  const { getLogs, createBalances } = options

  const [v1Logs, seaportLogs, executionLogs, execution721MakerFeePackedLogs, execution721TakerFeePackedLogs] = await Promise.all([
    getLogs({ target: BLUR_V1, eventAbi: abis.OrdersMatched }), // v1Logs
    getLogs({ targets: Object.values(SEAPORT), eventAbi: abis.OrderFulfilled, topics: [new Interface([abis.OrderFulfilled]).getEvent("OrderFulfilled")!.topicHash, null, zeroPadValue(BLUR_SEAPORT_ZONE, 32)] }), // seaportLogs: [OrderFulfilled, any offerer, Blur zone]
    getLogs({ target: BLUR_V2, eventAbi: abis.Execution }), // executionLogs
    getLogs({ target: BLUR_V2, eventAbi: abis.Execution721MakerFeePacked }), // execution721MakerFeePackedLogs
    getLogs({ target: BLUR_V2, eventAbi: abis.Execution721TakerFeePacked }), // execution721TakerFeePackedLogs
  ])

  const v1Fees = getBlurV1Fees(createBalances, v1Logs)
  const seaportFees = getBlurSeaportFees(createBalances, seaportLogs)
  const v2Fees = getBlurV2Fees(createBalances, executionLogs, execution721MakerFeePackedLogs, execution721TakerFeePackedLogs)

  const creatorFees = createBalances()
  creatorFees.addBalances(v1Fees.creatorFees)
  creatorFees.addBalances(seaportFees.creatorFees)
  creatorFees.addBalances(v2Fees.creatorFees)

  const protocolFees = createBalances()
  protocolFees.addBalances(v2Fees.protocolFees)

  const dailyFees = createBalances()
  dailyFees.addBalances(creatorFees, METRIC.CREATOR_FEES)
  dailyFees.addBalances(protocolFees, METRIC.PROTOCOL_FEES)

  return {
    dailyFees,
    dailyRevenue: protocolFees.clone(1, LABEL_PROTOCOL_FEES_TO_BLUR),
    dailyProtocolRevenue: protocolFees.clone(1, LABEL_PROTOCOL_FEES_TO_BLUR),
    dailySupplySideRevenue: creatorFees.clone(1, LABEL_CREATOR_FEES_TO_CREATORS),
  }
}

const methodology = {
  Fees: "Creator royalties paid on NFT trades on Blur (Blur v1, Blur v2, and Blur orders filled through Seaport), plus protocol fees charged by Blur.",
  Revenue: "Protocol fees charged by Blur on NFT trades, kept by Blur.",
  ProtocolRevenue: "Protocol fees charged by Blur on NFT trades, kept by Blur.",
  SupplySideRevenue: "Creator royalties paid on NFT trades on Blur, which go to the collections' creators.",
}

const breakdownMethodology = {
  Fees: {
    [METRIC.CREATOR_FEES]: methodology.SupplySideRevenue,
    [METRIC.PROTOCOL_FEES]: methodology.Revenue,
  },
  Revenue: {
    [LABEL_PROTOCOL_FEES_TO_BLUR]: methodology.Revenue,
  },
  ProtocolRevenue: {
    [LABEL_PROTOCOL_FEES_TO_BLUR]: methodology.ProtocolRevenue,
  },
  SupplySideRevenue: {
    [LABEL_CREATOR_FEES_TO_CREATORS]: methodology.SupplySideRevenue,
  },
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  chains: [CHAIN.ETHEREUM],
  fetch,
  start: '2022-10-19',
  methodology,
  breakdownMethodology
}
export default adapter
