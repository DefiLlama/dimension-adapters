import { FetchOptions, SimpleAdapter } from '../adapters/types'
import { CHAIN } from '../helpers/chains'
import ADDRESSES from '../helpers/coreAssets.json'
import { getPositionedLogArgs } from '../helpers/logs'
import { METRIC } from '../helpers/metrics'

// https://docs.saabfi.com/smart-contracts
const BTC4STABLE = '0xa3d1AbAbeF81311D2011bcb6804D1bfdaEA7C43A'
const MICROLOANS = '0x168D9F87Da7e66a7A7d2Cfed451e904E4732d0f3'
const RELEASER = '0x35442A9b24a06f3edff78d1cABA5e09D7976494f'
const USDC = ADDRESSES.base.USDC
// https://basescan.org/tx/0xb650e04fc799e4ad960c48b61c4fd2c4589bbf0c6ef290a6e657439d598ca7e0
const FIRST_LOAN_BLOCK = 71114351

const totalInterest = async (api: FetchOptions['fromApi'], loanIds: string[]) => {
  if (!loanIds.length) return 0n
  const statuses = await api.multiCall({
    target: BTC4STABLE,
    abi: 'function getPaymentStatus(uint256 loanId) view returns ((uint256 outstandingPrincipal, uint256 outstandingInterest, uint256 totalInterestAccrued, uint256 principalPaid, uint256 interestPaid, uint256 firstBillPrincipalTarget, uint256 firstBillInterestTarget, uint256 firstBillDueTimestamp, uint256 firstDefaultTimestamp, uint256 maturityTimestamp, uint256 finalDefaultTimestamp, bool firstBillCheckpointed, bool firstBillSatisfied) status)',
    calls: loanIds,
  })
  if (statuses.length !== loanIds.length) throw new Error('Incomplete SaabFi payment statuses')
  return statuses.reduce<bigint>((sum, status) => sum + BigInt(status.totalInterestAccrued), 0n)
}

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

  const toBlock = await options.getToBlock()
  if (toBlock >= FIRST_LOAN_BLOCK) {
    const fromBlock = await options.getFromBlock()
    const transitions = await getPositionedLogArgs(options, {
      target: MICROLOANS,
      eventAbi: 'event LoanStatusTransition(uint256 indexed loanId, uint8 oldStatus, uint8 newStatus)',
      fromBlock: FIRST_LOAN_BLOCK,
      toBlock,
    })

    // Microloans initializes each loan from INVALID (0) and leaves ACTIVE (2) on payoff or default.
    const opened = new Map<string, number>()
    for (const { loanId, oldStatus, blockNumber } of transitions) {
      if (BigInt(oldStatus) === 0n) opened.set(loanId.toString(), blockNumber)
    }
    if (!opened.size) throw new Error('Missing SaabFi loan history')
    for (const { loanId, oldStatus, blockNumber } of transitions) {
      if (BigInt(oldStatus) === 2n && blockNumber < fromBlock) opened.delete(loanId.toString())
    }

    const existing = [...opened].filter(([, block]) => block < fromBlock).map(([id]) => id)
    const startInterest = await totalInterest(options.fromApi, existing)
    const endInterest = await totalInterest(options.toApi, [...opened.keys()])
    const interest = endInterest - startInterest
    dailyFees.add(USDC, interest, METRIC.BORROW_INTEREST)
    dailyRevenue.add(USDC, interest, 'Borrow Interest To Protocol')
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
    Fees: 'Fees include upfront commitment fees and interest accrued on USDC loans, excluding principal repayments.',
    Revenue: 'SaabFi earns all commitment fees and accrued interest on USDC loans because it funds the loans itself.',
    SupplySideRevenue: 'SaabFi funds the loans itself and pays no share of fees or interest to outside lenders.',
    ProtocolRevenue: 'SaabFi retains commitment fees and accrued interest minus USDC spent on SAABFI buybacks during the period.',
    HoldersRevenue: 'SaabFi spends USDC from collected interest to buy back and burn SAABFI.',
  },
  breakdownMethodology: {
    Fees: {
      'Commitment Fees': 'USDC borrowers pay upfront when they open a loan.',
      [METRIC.BORROW_INTEREST]: 'Interest accrues on USDC loans even when borrowers make no payments during the period.',
    },
    Revenue: {
      'Commitment Fees To Company Safe': 'Borrowers pay commitment fees directly to the company Safe.',
      'Borrow Interest To Protocol': 'SaabFi earns all interest as it accrues on USDC loans.',
    },
    ProtocolRevenue: {
      'Commitment Fees To Company Safe': 'The company Safe keeps all commitment fees.',
      'Borrow Interest To Protocol': 'Accrued interest less USDC spent on SAABFI buybacks during the period.',
    },
    HoldersRevenue: {
      [METRIC.TOKEN_BUY_BACK]: 'USDC spent on completed SAABFI buybacks, excluding funds still in the reserve.',
    },
  },
}

export default adapter
