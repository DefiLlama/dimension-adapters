import ADDRESSES from '../helpers/coreAssets.json'
import { FetchOptions, SimpleAdapter } from '../adapters/types'
import { CHAIN } from '../helpers/chains'

// https://docs.firelight.finance/protocol-architecture/on-chain-components
const COVER_ORDER_ALLOCATOR = '0x462790656e03DA468c1b939a5c3F7AD6F0Cd30aE'
const INCIDENT_MANAGER = '0xE9041819be57C22f985Dc4237ba0B448e6Bb86aD'

const COVER_ORDER_SETTLED = 'event CoverOrderSettled(uint256 coverOrderId, uint8 status, uint256 allocatedCoverAmount, uint256 allocatedPremiumAmount)'
const INCIDENT_PAYOUT_EXECUTED = 'event IncidentPayoutExecuted(uint256 indexed incidentId, uint256 indexed assessmentRoundId, uint256 indexed incidentPeriod, uint256 executionPeriod, address payoutReceiver, address firstLossBufferPayer, address firstLossBufferToken, uint256 firstLossTokenAmount, uint256 totalAssessmentLoss, uint256 vaultRequestedAmount, uint256 vaultPaidAmount)'

// 15% of every settlement is sent on chain to the treasury Safe 0xDc0e815894B8Fca641988B6BCE8Da9B13F906C8f
const TREASURY_SHARE = 0.15

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances()
  const dailyRevenue = options.createBalances()
  const dailySupplySideRevenue = options.createBalances()

  const settledOrders = await options.getLogs({ target: COVER_ORDER_ALLOCATOR, eventAbi: COVER_ORDER_SETTLED })

  for (const { allocatedPremiumAmount } of settledOrders) {
    const premium = Number(allocatedPremiumAmount) / 1e12 // 18 decimals in the event, 6 in USDT0
    dailyFees.add(ADDRESSES.flare.USDT0, premium, 'Cover Premiums')
    dailyRevenue.add(ADDRESSES.flare.USDT0, premium * TREASURY_SHARE, 'Cover Premiums To Treasury')
    dailySupplySideRevenue.add(ADDRESSES.flare.USDT0, premium * (1 - TREASURY_SHARE), 'Cover Premiums To Stakers')
  }

  const claimPayouts = await options.getLogs({ target: INCIDENT_MANAGER, eventAbi: INCIDENT_PAYOUT_EXECUTED })

  for (const { firstLossBufferToken, firstLossTokenAmount, vaultPaidAmount } of claimPayouts) {
    const paidByBuffer = Number(firstLossTokenAmount)
    const paidByStakers = Number(vaultPaidAmount)
    dailyFees.add(firstLossBufferToken, -paidByBuffer, 'Claims Paid')
    dailyFees.add(ADDRESSES.flare.FXRP, -paidByStakers, 'Claims Paid')
    dailyRevenue.add(firstLossBufferToken, -paidByBuffer, 'Claims Paid By First-Loss Buffer')
    dailySupplySideRevenue.add(ADDRESSES.flare.FXRP, -paidByStakers, 'Claims Paid By Stakers')
  }

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  }
}

const methodology = {
  Fees: 'Premiums paid by vault operators for DeFi cover, counted in full on the day the cover is settled for its 30-day period, minus claims paid out. Incentives added on top for stakers are not included.',
  Revenue: '15% of cover premiums kept by the Firelight treasury, minus claims paid from its First-Loss Buffer.',
  ProtocolRevenue: '15% of cover premiums sent to the Firelight treasury, minus claims paid from its First-Loss Buffer.',
  SupplySideRevenue: '85% of cover premiums paid to stXRP stakers who back the cover, minus claims paid from their staked FXRP.',
}

const breakdownMethodology = {
  Fees: {
    'Cover Premiums': 'Premiums paid by vault operators for DeFi cover.',
    'Claims Paid': 'Claims paid out to covered vaults, deducted from fees.',
  },
  Revenue: {
    'Cover Premiums To Treasury': '15% of cover premiums, kept by the Firelight treasury.',
    'Claims Paid By First-Loss Buffer': 'Claims paid from the Firelight-funded First-Loss Buffer, deducted from revenue.',
  },
  ProtocolRevenue: {
    'Cover Premiums To Treasury': '15% of cover premiums, sent to the Firelight treasury.',
    'Claims Paid By First-Loss Buffer': 'Claims paid from the Firelight-funded First-Loss Buffer, deducted from protocol revenue.',
  },
  SupplySideRevenue: {
    'Cover Premiums To Stakers': '85% of cover premiums, converted to FXRP and added to the stXRP vault.',
    'Claims Paid By Stakers': 'Claims paid from staked FXRP once the First-Loss Buffer is used up, deducted from staker earnings.',
  },
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.FLARE],
  start: '2026-10-06',
  methodology,
  breakdownMethodology,
  allowNegativeValue: true, // claims paid out can exceed the premiums collected that day
}

export default adapter
