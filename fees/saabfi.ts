import { FetchOptions, SimpleAdapter } from '../adapters/types'
import { CHAIN } from '../helpers/chains'
import ADDRESSES from '../helpers/coreAssets.json'
import { METRIC } from '../helpers/metrics'

// https://docs.saabfi.com/smart-contracts
const BTC4STABLE = '0xa3d1AbAbeF81311D2011bcb6804D1bfdaEA7C43A'
const RELEASER = '0x35442A9b24a06f3edff78d1cABA5e09D7976494f'
const USDC = ADDRESSES.base.USDC

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances()
  const dailyRevenue = options.createBalances()
  const dailyHoldersRevenue = options.createBalances()

  const commitments = await options.getLogs({
    target: BTC4STABLE,
    eventAbi: 'event CommitmentFeePaid(address indexed borrower, address indexed recipient, uint256 amount)',
  })
  for (const { amount } of commitments) {
    dailyFees.add(USDC, amount, 'Commitment Fees')
    dailyRevenue.add(USDC, amount, 'Commitment Fees To Company Safe')
  }

  const payments = await options.getLogs({
    target: BTC4STABLE,
    eventAbi: 'event USDCPaymentMade(uint256 indexed loanId, address indexed borrower, uint256 actualPaymentAmount, uint256 principalApplied, uint256 interestApplied, uint256 remainingPrincipal, uint256 remainingInterest, address interestRecipient)',
  })
  for (const { interestApplied } of payments) {
    dailyFees.add(USDC, interestApplied, METRIC.BORROW_INTEREST)
    dailyRevenue.add(USDC, interestApplied, 'Borrow Interest To Protocol')
  }

  const buybacks = await options.getLogs({
    target: RELEASER,
    eventAbi: 'event BuybackExecuted(uint256 usdcSpent, uint256 saabfiBurned, uint256 minSaabfiOut)',
  })
  for (const { usdcSpent } of buybacks) {
    dailyHoldersRevenue.add(USDC, usdcSpent, METRIC.TOKEN_BUY_BACK)
  }

  const dailyProtocolRevenue = dailyRevenue.clone()
  dailyProtocolRevenue.subtract(dailyHoldersRevenue, 'Borrow Interest To Protocol')

  return { dailyFees, dailyRevenue, dailySupplySideRevenue: 0, dailyProtocolRevenue, dailyHoldersRevenue }
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  chains: [CHAIN.BASE],
  start: '2026-12-16',
  fetch,
  allowNegativeValue: true, // Buybacks can spend interest collected in earlier periods and exceed current revenue.
  methodology: {
    Fees: 'Fees include upfront commitment fees and interest paid in USDC, excluding principal repayments.',
    Revenue: 'SaabFi earns all commitment fees and interest paid in USDC because it funds the loans itself.',
    SupplySideRevenue: 'SaabFi funds the loans itself and pays no share of fees or interest to outside lenders.',
    ProtocolRevenue: 'SaabFi retains commitment fees and paid interest minus USDC spent on SAABFI buybacks during the period.',
    HoldersRevenue: 'SaabFi spends USDC from collected interest to buy back and burn SAABFI.',
  },
  breakdownMethodology: {
    Fees: {
      'Commitment Fees': 'USDC borrowers pay upfront when they open a loan.',
      [METRIC.BORROW_INTEREST]: 'The interest portion of each USDC loan payment.',
    },
    Revenue: {
      'Commitment Fees To Company Safe': 'Borrowers pay commitment fees directly to the company Safe.',
      'Borrow Interest To Protocol': 'SaabFi collects the full interest payment before setting aside funds for buybacks.',
    },
    ProtocolRevenue: {
      'Commitment Fees To Company Safe': 'The company Safe keeps all commitment fees.',
      'Borrow Interest To Protocol': 'Interest received less USDC spent on SAABFI buybacks during the period.',
    },
    HoldersRevenue: {
      [METRIC.TOKEN_BUY_BACK]: 'USDC spent on completed SAABFI buybacks, excluding funds still in the reserve.',
    },
  },
}

export default adapter
