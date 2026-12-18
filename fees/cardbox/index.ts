import ADDRESSES from '../../helpers/coreAssets.json'
import { FetchOptions, SimpleAdapter } from '../../adapters/types'
import { CHAIN } from '../../helpers/chains'
import { PHYSICAL_CARD_COSTS } from '../../helpers/physicalCards'

// Production CardPool proxy from CardBox's bsc-mainnet deployment config.
const CARD_POOL = '0xe2600C0b8ba8A2A6f583c93c2F574827a9c385b3'
// Production CardMarketplace proxy from CardBox's bsc-mainnet deployment config.
const CARD_MARKETPLACE = '0xB58b9Fad3E2621BA457aEaA8B80f85610313AdaB'
// BNB Smart Chain USDT, 18 decimals.
const USDT = ADDRESSES.bsc.USDT

const PURCHASE_PACK_COMPLETED =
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
const MARKETPLACE_FEES = 'Marketplace Fees'

const fetch = async (options: FetchOptions) => {
  const [purchaseLogs, repurchaseLogs, cardBoxRepurchaseLogs, soldLogs, offerAcceptedLogs] = await Promise.all([
    options.getLogs({ target: CARD_POOL, eventAbi: PURCHASE_PACK_COMPLETED }),
    options.getLogs({ target: CARD_POOL, eventAbi: CARD_REPURCHASED }),
    options.getLogs({ target: CARD_POOL, eventAbi: CARD_BOX_REPURCHASED }),
    options.getLogs({ target: CARD_MARKETPLACE, eventAbi: SOLD }),
    options.getLogs({ target: CARD_MARKETPLACE, eventAbi: OFFER_ACCEPTED }),
  ])

  const dailyVolume = options.createBalances()
  const dailyFees = options.createBalances()

  for (const log of purchaseLogs) {
    dailyVolume.add(USDT, log.usdtAmount)
    dailyFees.add(USDT, log.usdtAmount, PACK_SALES)
  }

  for (const log of repurchaseLogs) {
    dailyFees.subtractToken(USDT, log.price, PACK_SALES)
  }

  for (const log of cardBoxRepurchaseLogs) {
    dailyFees.subtractToken(USDT, log.price, PACK_SALES)
  }

  for (const log of soldLogs) {
    dailyVolume.add(USDT, log.price)
    dailyFees.add(USDT, log.protocolFee, MARKETPLACE_FEES)
  }

  for (const log of offerAcceptedLogs) {
    dailyVolume.add(USDT, log.price)
    dailyFees.add(USDT, log.protocolFee, MARKETPLACE_FEES)
  }

  return {
    dailyVolume,
    dailyFees,
    dailyRevenue: dailyFees,
    dailyUserFees: dailyFees,
    dailyProtocolRevenue: dailyFees,
  }
}

const methodology = {
  Volume: 'USDT-denominated CardBox pack sales and secondary-market trades settled on BNB Smart Chain.',
  Fees: 'USDT pack sales net of CardBox card and card-box buybacks, plus secondary-market protocol fees.',
  Revenue: 'Net USDT pack sales after buybacks plus secondary-market protocol fees retained by CardBox.',
  UserFees: 'Net USDT paid by users for CardBox packs after buybacks, plus secondary-market protocol fees.',
  ProtocolRevenue: 'Net USDT pack sales after buybacks plus secondary-market protocol fees retained by CardBox.',
}

const breakdownMethodology = {
  Fees: {
    [PACK_SALES]: 'USDT paid in PurchasePackCompletedV2 events, net of CardRepurchased and CardBoxRepurchasedAndBurned buybacks.',
    [MARKETPLACE_FEES]: 'Protocol fees emitted by Sold and OfferAccepted events.',
  },
  Revenue: {
    [PACK_SALES]: 'USDT paid in PurchasePackCompletedV2 events, net of CardRepurchased and CardBoxRepurchasedAndBurned buybacks, retained by CardBox.',
    [MARKETPLACE_FEES]: 'Protocol fees emitted by Sold and OfferAccepted events and retained by CardBox.',
  },
  UserFees: {
    [PACK_SALES]: 'USDT paid in PurchasePackCompletedV2 events, net of CardRepurchased and CardBoxRepurchasedAndBurned buybacks.',
    [MARKETPLACE_FEES]: 'Protocol fees emitted by Sold and OfferAccepted events.',
  },
  ProtocolRevenue: {
    [PACK_SALES]: 'USDT paid in PurchasePackCompletedV2 events, net of CardRepurchased and CardBoxRepurchasedAndBurned buybacks, retained by CardBox.',
    [MARKETPLACE_FEES]: 'Protocol fees emitted by Sold and OfferAccepted events and retained by CardBox.',
  },
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  allowNegativeValue: true, // Collectible buybacks can exceed pack sales during a short window.
  fetch,
  chains: [CHAIN.BSC],
  start: '2026-03-12',
  methodology,
  breakdownMethodology,
  unknownBreakdownMethodology: PHYSICAL_CARD_COSTS,
}

export default adapter
