import ADDRESSES from '../../helpers/coreAssets.json'
import { FetchOptions, SimpleAdapter } from '../../adapters/types'
import { CHAIN } from '../../helpers/chains'
import { PHYSICAL_CARD_COSTS } from '../../helpers/physicalCards'

// CardPool proxy: its treasury() is the marketplace's feeRecipient() 0x5c0C13c6eD1484a9Ae427501622e36BcccF60059
const CARD_POOL = '0xe2600C0b8ba8A2A6f583c93c2F574827a9c385b3'
// CardMarketplace proxy, listed in the cardbox.io frontend
const CARD_MARKETPLACE = '0xB58b9Fad3E2621BA457aEaA8B80f85610313AdaB'
const USDT = ADDRESSES.bsc.USDT

const PURCHASE_PACK_COMPLETED =
  'event PurchasePackCompleted(bytes32 indexed requestId, address indexed user, uint32 packId, uint16 quantity, uint8 paymentMethod, uint256 usdtAmount, uint256 voucherAmount, uint256 pointsAmount, uint256 returnPoints, uint256 voucherPrize, uint256[] tokenIds)'
const PURCHASE_PACK_COMPLETED_V2 =
  'event PurchasePackCompletedV2(bytes32 indexed requestId, address indexed user, uint32 packId, uint16 quantity, uint8 paymentMethod, uint256 usdtAmount, uint256 voucherAmount, uint256 pointsAmount, uint256 returnPoints, uint256 voucherPrize, uint256[] tokenIds, uint256[] cardBoxTokenIds)'
const CARD_REPURCHASED =
  'event CardRepurchased(uint256 indexed tokenId, address indexed seller, uint256 price)'
const CARD_BOX_REPURCHASED =
  'event CardBoxRepurchasedAndBurned(uint256 indexed tokenId, address indexed seller, uint256 indexed templateId, uint256 price)'
const SOLD =
  'event Sold(uint256 indexed orderId, uint256 indexed tokenId, address indexed seller, address buyer, uint256 price, uint256 protocolFee)'
const OFFER_ACCEPTED =
  'event OfferAccepted(uint256 indexed orderId, uint256 indexed tokenId, address indexed seller, address bidder, uint256 price, uint256 protocolFee)'

const PACK_SALES = 'Pack Sales'
const PACK_BUYBACKS = 'Pack Buyback Spends'
const MARKETPLACE_FEES = 'Marketplace Fees'

const fetch = async (options: FetchOptions) => {
  const [purchaseLogs, purchaseV2Logs, cardRepurchaseLogs, cardBoxRepurchaseLogs, soldLogs, offerAcceptedLogs] = await Promise.all([
    options.getLogs({ target: CARD_POOL, eventAbi: PURCHASE_PACK_COMPLETED }),
    options.getLogs({ target: CARD_POOL, eventAbi: PURCHASE_PACK_COMPLETED_V2 }),
    options.getLogs({ target: CARD_POOL, eventAbi: CARD_REPURCHASED }),
    options.getLogs({ target: CARD_POOL, eventAbi: CARD_BOX_REPURCHASED }),
    options.getLogs({ target: CARD_MARKETPLACE, eventAbi: SOLD }),
    options.getLogs({ target: CARD_MARKETPLACE, eventAbi: OFFER_ACCEPTED }),
  ])

  const dailyVolume = options.createBalances()
  const dailyFees = options.createBalances()

  for (const log of [...purchaseLogs, ...purchaseV2Logs]) {
    dailyVolume.add(USDT, log.usdtAmount)
    dailyFees.add(USDT, log.usdtAmount, PACK_SALES)
  }

  for (const log of [...cardRepurchaseLogs, ...cardBoxRepurchaseLogs]) {
    dailyFees.subtractToken(USDT, log.price, PACK_BUYBACKS)
  }

  for (const log of [...soldLogs, ...offerAcceptedLogs]) {
    dailyVolume.add(USDT, log.price)
    dailyFees.add(USDT, log.protocolFee, MARKETPLACE_FEES)
  }

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue: dailyFees.clone(),
    dailyProtocolRevenue: dailyFees.clone(),
  }
}

const FEES_METHODOLOGY = 'USDT users pay for card packs, minus the USDT CardBox pays users who sell cards or card boxes back to it, plus the 2.5% fee CardBox takes on marketplace sales; the part of a pack paid with vouchers, points or offchain fiat is not counted.'

const methodology = {
  Volume: 'USDT paid for CardBox card packs plus card sales and accepted offers on the CardBox marketplace, excluding the part of a pack paid with vouchers, points or offchain fiat, and cards sold back to CardBox.',
  Fees: FEES_METHODOLOGY,
  UserFees: FEES_METHODOLOGY,
  Revenue: 'USDT pack sales minus card buybacks, plus the 2.5% marketplace fee, all kept by CardBox; the offchain cost of buying, grading and vaulting the physical cards is not deducted.',
  ProtocolRevenue: 'USDT pack sales minus card buybacks, plus the 2.5% marketplace fee, all sent to the CardBox treasury.',
}

const PACK_SALES_METHODOLOGY = 'USDT users pay for card packs; the part paid with vouchers, points or offchain fiat is not counted.'
const PACK_BUYBACKS_METHODOLOGY = 'USDT CardBox pays users who sell cards or card boxes back to it, subtracted.'
const MARKETPLACE_FEES_METHODOLOGY = '2.5% fee CardBox takes on marketplace sales and accepted offers.'

const breakdownMethodology = {
  Fees: {
    [PACK_SALES]: PACK_SALES_METHODOLOGY,
    [PACK_BUYBACKS]: PACK_BUYBACKS_METHODOLOGY,
    [MARKETPLACE_FEES]: MARKETPLACE_FEES_METHODOLOGY,
  },
  UserFees: {
    [PACK_SALES]: PACK_SALES_METHODOLOGY,
    [PACK_BUYBACKS]: PACK_BUYBACKS_METHODOLOGY,
    [MARKETPLACE_FEES]: MARKETPLACE_FEES_METHODOLOGY,
  },
  Revenue: {
    [PACK_SALES]: 'USDT users pay for card packs, kept by CardBox.',
    [PACK_BUYBACKS]: 'USDT CardBox pays users who sell cards or card boxes back to it, subtracted.',
    [MARKETPLACE_FEES]: '2.5% fee on marketplace sales and accepted offers, kept by CardBox.',
  },
  ProtocolRevenue: {
    [PACK_SALES]: 'USDT users pay for card packs, sent to the CardBox treasury.',
    [PACK_BUYBACKS]: 'USDT CardBox pays users who sell cards or card boxes back to it, subtracted.',
    [MARKETPLACE_FEES]: '2.5% fee on marketplace sales and accepted offers, sent to the CardBox treasury.',
  },
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  allowNegativeValue: true, // USDT buybacks can exceed USDT pack sales, since packs are also bought with vouchers and points
  fetch,
  chains: [CHAIN.BSC],
  start: '2026-03-14',
  methodology,
  breakdownMethodology,
  unknownBreakdownMethodology: PHYSICAL_CARD_COSTS,
}

export default adapter
