import { FetchOptions, SimpleAdapter } from '../adapters/types'
import { CHAIN } from '../helpers/chains'
import { METRIC } from '../helpers/metrics'

// Forest Road proxies, verified on Etherscan as ReserveManager, WaterfallEngine and sUSDfr
const RESERVE_MANAGER = '0x8317736611B542DDb4A820fE344b621A904BdD48'
const WATERFALL_ENGINE = '0xED7F98103Ef13D27D572Cb4b790e6cf54C27b063'
const SUSDFR = '0xAF559d1D59B33ca4b950AB2091372Af8a773E234'

const SNAPSHOT_ABI = 'function accrualSnapshot() view returns ((uint256 gross, uint256 unposted, uint256 unissued, uint256 seniorUnissued, uint256 feeUnissued, address feeRecipient, uint64 accruedThrough, bool enabled, bool fresh))'
const ACCRUAL_MATERIALIZED = 'event AccrualMaterialized(uint256 indexed nonce, uint64 indexed at, uint8 legs, uint256 senior, uint256 fee)'
const ORIGINATION_FEE_CHARGED = 'event OriginationFeeCharged(uint256 indexed tokenId, uint256 indexed classId, uint256 fee)'
const ORIGINATION_FEE_WITHHELD = 'event OriginationFeeWithheldForBackingRepair(uint256 indexed tokenId, uint256 withheld, uint256 deficitRemaining)'

const BPS = 10_000n

const LABELS = {
  ORIGINATION_FEES: 'Origination Fees',
  INTEREST_TO_PROTOCOL: 'Borrow Interest To Protocol',
  PERFORMANCE_FEES_TO_PROTOCOL: 'Performance Fees To Protocol',
  ORIGINATION_FEES_TO_PROTOCOL: 'Origination Fees To Protocol',
  INTEREST_TO_SUSDFR: 'Borrow Interest To sUSDfr Stakers',
  ORIGINATION_FEES_TO_BACKING: 'Origination Fees To USDfr Backing',
}

const toUsd = (value: bigint) => Number(value) / 1e18

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances()
  const dailyRevenue = options.createBalances()
  const dailySupplySideRevenue = options.createBalances()

  const fromBlock = await options.getFromBlock()
  const [snapshotStart, snapshotEnd] = await Promise.all([
    options.fromApi.call({ target: RESERVE_MANAGER, abi: SNAPSHOT_ABI }),
    options.toApi.call({ target: RESERVE_MANAGER, abi: SNAPSHOT_ABI }),
  ])
  const [performanceFeeBps, highWaterMark, feeExchangeRate] = await options.toApi.batchCall([
    { target: SUSDFR, abi: 'uint16:performanceFeeBps' },
    { target: SUSDFR, abi: 'uint256:highWaterMark' },
    { target: SUSDFR, abi: 'uint256:feeExchangeRate' },
  ])
  const [materialized, originationCharged, originationWithheld] = await Promise.all([
    options.getLogs({ target: RESERVE_MANAGER, eventAbi: ACCRUAL_MATERIALIZED, onlyArgs: false }),
    options.getLogs({ target: WATERFALL_ENGINE, eventAbi: ORIGINATION_FEE_CHARGED }),
    options.getLogs({ target: WATERFALL_ENGINE, eventAbi: ORIGINATION_FEE_WITHHELD }),
  ])

  // gross only grows; feeUnissued drops by the fee minted in AccrualMaterialized
  const feeMinted = materialized
    .filter((log: any) => Number(log.blockNumber) > fromBlock)
    .reduce((sum: bigint, log: any) => sum + BigInt(log.args.fee), 0n)
  const grossInterest = BigInt(snapshotEnd.gross) - BigInt(snapshotStart.gross)
  const interestToProtocol = BigInt(snapshotEnd.feeUnissued) - BigInt(snapshotStart.feeUnissued) + feeMinted
  const seniorInterest = grossInterest - interestToProtocol
  const performanceFee = BigInt(feeExchangeRate) >= BigInt(highWaterMark)
    ? seniorInterest * BigInt(performanceFeeBps) / BPS
    : 0n

  dailyFees.addUSDValue(toUsd(grossInterest), METRIC.BORROW_INTEREST)
  dailyRevenue.addUSDValue(toUsd(interestToProtocol), LABELS.INTEREST_TO_PROTOCOL)
  dailyRevenue.addUSDValue(toUsd(performanceFee), LABELS.PERFORMANCE_FEES_TO_PROTOCOL)
  dailySupplySideRevenue.addUSDValue(toUsd(seniorInterest - performanceFee), LABELS.INTEREST_TO_SUSDFR)

  const charged = originationCharged.reduce((sum: bigint, log: any) => sum + BigInt(log.fee), 0n)
  const withheld = originationWithheld.reduce((sum: bigint, log: any) => sum + BigInt(log.withheld), 0n)
  dailyFees.addUSDValue(toUsd(charged), LABELS.ORIGINATION_FEES)
  dailyRevenue.addUSDValue(toUsd(charged - withheld), LABELS.ORIGINATION_FEES_TO_PROTOCOL)
  dailySupplySideRevenue.addUSDValue(toUsd(withheld), LABELS.ORIGINATION_FEES_TO_BACKING)

  return {
    dailyFees,
    dailyUserFees: dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  }
}

const methodology = {
  Fees: 'Interest borrowers owe on Forest Road credit facilities, counted as it accrues on-chain, plus the origination fee (2% of principal by default) charged when a facility is funded.',
  UserFees: 'Interest and origination fees paid by the credit-facility borrowers.',
  Revenue: 'The protocol fee on facility interest (10% today), counted as it accrues and owed to the protocol fee recipient until minted; the sUSDfr performance fee (10% of senior interest today, only while the vault is above its high-water mark), minted as sUSDfr shares; and origination fees, minted as USDfr to the protocol fee recipient.',
  ProtocolRevenue: 'The interest protocol fee (10% today, owed until minted), the sUSDfr performance fee (10% of senior interest today, minted as sUSDfr shares) and origination fees (minted as USDfr), all going to the protocol fee recipient Safe.',
  SupplySideRevenue: 'Facility interest earned by sUSDfr stakers after the protocol and performance fees, plus any origination fee withheld as USDfr backing.',
}

const breakdownMethodology = {
  Fees: {
    [METRIC.BORROW_INTEREST]: 'Interest accrued on deployed facility principal, from the ReserveManager accrual book.',
    [LABELS.ORIGINATION_FEES]: 'Origination fee charged on each funded facility and capitalized into its principal.',
  },
  UserFees: {
    [METRIC.BORROW_INTEREST]: 'Interest accrued on deployed facility principal, from the ReserveManager accrual book.',
    [LABELS.ORIGINATION_FEES]: 'Origination fee charged on each funded facility and capitalized into its principal.',
  },
  Revenue: {
    [LABELS.INTEREST_TO_PROTOCOL]: 'Protocol fee share of gross facility interest, owed to the protocol fee recipient until it is minted.',
    [LABELS.PERFORMANCE_FEES_TO_PROTOCOL]: 'sUSDfr performance fee on the senior interest while the vault is above its high-water mark, minted as sUSDfr shares to the protocol fee recipient.',
    [LABELS.ORIGINATION_FEES_TO_PROTOCOL]: 'Origination fees minted as USDfr to the protocol fee recipient.',
  },
  ProtocolRevenue: {
    [LABELS.INTEREST_TO_PROTOCOL]: 'Protocol fee share of gross facility interest, owed to the protocol fee recipient until it is minted.',
    [LABELS.PERFORMANCE_FEES_TO_PROTOCOL]: 'sUSDfr performance fee on the senior interest while the vault is above its high-water mark, minted as sUSDfr shares to the protocol fee recipient.',
    [LABELS.ORIGINATION_FEES_TO_PROTOCOL]: 'Origination fees minted as USDfr to the protocol fee recipient.',
  },
  SupplySideRevenue: {
    [LABELS.INTEREST_TO_SUSDFR]: 'Senior facility interest left to sUSDfr stakers after the performance fee.',
    [LABELS.ORIGINATION_FEES_TO_BACKING]: 'Origination fee kept in the reserve as USDfr backing instead of being minted to the protocol.',
  },
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ETHEREUM],
  start: '2026-09-19',
  methodology,
  breakdownMethodology,
}

export default adapter
