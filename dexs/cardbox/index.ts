import { httpGet } from '../../utils/fetchURL'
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

// CardBox's public DefiLlama evidence endpoint.
const FIAT_SALES_URL = 'https://api.cardbox.io/public/defillama/fiat-pack-sales'
// The endpoint accepts at most 50 request IDs per query.
const BATCH_SIZE = 50

// Fiat settles off-chain. Only include successful orders matching both the emitted ID and transaction.
async function getFiatSales(requests: Map<string, string>, toBlock: number) {
  const ids = [...requests.keys()]
  let total = 0n
  for (let i = 0; i < ids.length; i += BATCH_SIZE) {
    const batch = ids.slice(i, i + BATCH_SIZE)
    // CardBox packs are recorded on BSC, whose EVM chain ID is 56.
    const result = await httpGet(FIAT_SALES_URL, { params: { chainId: 56, toBlock, requestIds: batch.join(',') } })
    if (result.chainId !== 56 || result.toBlock !== toBlock || result.complete !== true || !(result.lastSyncedBlock >= toBlock))
      throw new Error(`CardBox fiat sales not synced through block ${toBlock}`)

    const pending = new Set(batch)
    for (const sale of result.fiatSales) {
      const id = sale.requestId.toLowerCase()
      if (!pending.delete(id) || requests.get(id) !== sale.transactionHash.toLowerCase() || !/^[1-9]\d*$/.test(sale.recognizedAmount))
        throw new Error(`Invalid CardBox fiat evidence for ${id}`)
      total += BigInt(sale.recognizedAmount)
    }
  }
  // CardBox reports USD principal at 18 decimals on BSC, excluding payment surcharges.
  return Number(total) / 1e18
}

const fetch = async (options: FetchOptions) => {
  const [purchaseLogs, purchaseV2Logs, cardRepurchaseLogs, cardBoxRepurchaseLogs, soldLogs, offerAcceptedLogs] = await Promise.all([
    options.getLogs({ target: CARD_POOL, eventAbi: PURCHASE_PACK_COMPLETED, onlyArgs: false }),
    options.getLogs({ target: CARD_POOL, eventAbi: PURCHASE_PACK_COMPLETED_V2, onlyArgs: false }),
    options.getLogs({ target: CARD_POOL, eventAbi: CARD_REPURCHASED }),
    options.getLogs({ target: CARD_POOL, eventAbi: CARD_BOX_REPURCHASED }),
    options.getLogs({ target: CARD_MARKETPLACE, eventAbi: SOLD }),
    options.getLogs({ target: CARD_MARKETPLACE, eventAbi: OFFER_ACCEPTED }),
  ])

  const dailyVolume = options.createBalances()
  const dailyFees = options.createBalances()

  const requests = new Map<string, string>()
  for (const { args, transactionHash } of [...purchaseLogs, ...purchaseV2Logs]) {
    if (BigInt(args.usdtAmount) === 0n) {
      const id = args.requestId.toLowerCase()
      const hash = transactionHash.toLowerCase()
      if (requests.has(id) && requests.get(id) !== hash) throw new Error(`Conflicting CardBox transactions for ${id}`)
      requests.set(id, hash)
      continue
    }
    dailyVolume.add(USDT, args.usdtAmount)
    dailyFees.add(USDT, args.usdtAmount, PACK_SALES)
  }

  if (requests.size) {
    const fiat = await getFiatSales(requests, await options.getToBlock())
    if (fiat > 0) {
      dailyVolume.addUSDValue(fiat)
      dailyFees.addUSDValue(fiat, PACK_SALES)
    }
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

const FEES_METHODOLOGY = 'USDT and verified fiat payments for packs, minus the USDT CardBox pays users who sell cards or card boxes back to it, plus the 2.5% fee CardBox takes on marketplace sales; the part of a pack paid with vouchers or points is not counted.'

const methodology = {
  Volume: 'Fiat sales count at the on-chain pack opening before subsequent refunds or disputes. USDT and verified fiat payments for CardBox card packs plus card sales and accepted offers on the CardBox marketplace, excluding the part of a pack paid with vouchers or points, and cards sold back to CardBox.',
  Fees: FEES_METHODOLOGY,
  UserFees: FEES_METHODOLOGY,
  Revenue: 'USDT and verified fiat pack sales minus card buybacks, plus the 2.5% marketplace fee, all kept by CardBox; the offchain cost of buying, grading and vaulting the physical cards is not deducted.',
  ProtocolRevenue: 'USDT and verified fiat pack sales minus card buybacks, plus the 2.5% marketplace fee, all sent to the CardBox treasury.',
}

const PACK_SALES_METHODOLOGY = 'USDT and verified fiat payments for packs at opening, before subsequent refunds or disputes; the part paid with vouchers or points is not counted.'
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
    [PACK_SALES]: 'USDT and verified fiat payments for packs, kept by CardBox.',
    [PACK_BUYBACKS]: 'USDT CardBox pays users who sell cards or card boxes back to it, subtracted.',
    [MARKETPLACE_FEES]: '2.5% fee on marketplace sales and accepted offers, kept by CardBox.',
  },
  ProtocolRevenue: {
    [PACK_SALES]: 'USDT and verified fiat payments for packs, sent to the CardBox treasury.',
    [PACK_BUYBACKS]: 'USDT CardBox pays users who sell cards or card boxes back to it, subtracted.',
    [MARKETPLACE_FEES]: '2.5% fee on marketplace sales and accepted offers, sent to the CardBox treasury.',
  },
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  allowNegativeValue: true, // USDT buybacks can exceed pack sales, since packs are also bought with vouchers and points
  fetch,
  chains: [CHAIN.BSC],
  start: '2026-03-14',
  methodology,
  breakdownMethodology,
  unknownBreakdownMethodology: PHYSICAL_CARD_COSTS,
}

export default adapter
