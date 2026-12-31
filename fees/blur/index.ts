import ADDRESSES from "../../helpers/coreAssets.json"
import { FetchOptions, SimpleAdapter } from "../../adapters/types"
import { CHAIN } from "../../helpers/chains"
import { METRIC } from "../../helpers/metrics";
import { BLUR_V1, BLUR_V2, blurAbis, getBlurSeaportLogs, isFungible, isOfferFill, toAsset, unpackFeeRate, unpackPrice } from "../../helpers/blur"

const LABEL_CREATOR_FEES_TO_CREATORS = 'Creator Fees To Creators'
const LABEL_PROTOCOL_FEES_TO_BLUR = 'Protocol Fees To Blur'

const feeAmount = (price: any, rate: any): bigint => {
  return BigInt(price) * BigInt(rate) / 10000n
}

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
  const creatorFees = createBalances()
  logs.forEach((log: any) => {
    const recipients = log.consideration.filter(isFungible) // exclude NFTs (ERC721 and ERC1155)
    if (!recipients.length) return
    const biggestValue = recipients.reduce((a: any, b: any) => a.amount > b.amount ? a : b)
    recipients.forEach((item: any) => {
      const isSellerProceeds = !isOfferFill(log) && item.recipient === biggestValue.recipient // this is sent to the NFT owner, doesn't include fees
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
    getLogs({ target: BLUR_V1, eventAbi: blurAbis.OrdersMatched }), // v1Logs
    getBlurSeaportLogs(getLogs), // seaportLogs
    getLogs({ target: BLUR_V2, eventAbi: blurAbis.Execution }), // executionLogs
    getLogs({ target: BLUR_V2, eventAbi: blurAbis.Execution721MakerFeePacked }), // execution721MakerFeePackedLogs
    getLogs({ target: BLUR_V2, eventAbi: blurAbis.Execution721TakerFeePacked }), // execution721TakerFeePackedLogs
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
