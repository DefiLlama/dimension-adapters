import ADDRESSES from '../../helpers/coreAssets.json'
import { FetchOptions, SimpleAdapter } from '../../adapters/types'
import { CHAIN } from '../../helpers/chains'

// Production CardPool proxy from CardBox's bsc-mainnet deployment config.
const CARD_POOL = '0xe2600C0b8ba8A2A6f583c93c2F574827a9c385b3'
// Production CardMarketplace proxy from CardBox's bsc-mainnet deployment config.
const CARD_MARKETPLACE = '0xB58b9Fad3E2621BA457aEaA8B80f85610313AdaB'
// BNB Smart Chain USDT, 18 decimals.
const USDT = ADDRESSES.bsc.USDT

const PURCHASE_PACK_COMPLETED =
  'event PurchasePackCompletedV2(bytes32 indexed requestId, address indexed user, uint32 packId, uint16 quantity, uint8 paymentMethod, uint256 usdtAmount, uint256 voucherAmount, uint256 pointsAmount, uint256 returnPoints, uint256 voucherPrize, uint256[] tokenIds, uint256[] cardBoxTokenIds)'
const SOLD =
  'event Sold(uint256 indexed orderId, uint256 indexed tokenId, address indexed seller, address buyer, uint256 price, uint256 protocolFee)'
const OFFER_ACCEPTED =
  'event OfferAccepted(uint256 indexed orderId, uint256 indexed tokenId, address indexed seller, address bidder, uint256 price, uint256 protocolFee)'


const fetch = async (options: FetchOptions) => {
  const [purchaseLogs, soldLogs, offerAcceptedLogs] = await Promise.all([
    options.getLogs({ target: CARD_POOL, eventAbi: PURCHASE_PACK_COMPLETED }),
    options.getLogs({ target: CARD_MARKETPLACE, eventAbi: SOLD }),
    options.getLogs({ target: CARD_MARKETPLACE, eventAbi: OFFER_ACCEPTED }),
  ])

  const dailyVolume = options.createBalances()

  for (const log of purchaseLogs) dailyVolume.add(USDT, log.usdtAmount)
  for (const log of soldLogs) dailyVolume.add(USDT, log.price)
  for (const log of offerAcceptedLogs) dailyVolume.add(USDT, log.price)

  return { dailyVolume }
}

const methodology = {
  Volume: 'Sum of USDT pack sales, fixed-price marketplace sales, and accepted marketplace offers settled on BNB Smart Chain.',
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.BSC],
  start: '2026-03-12',
  methodology,
}

export default adapter
