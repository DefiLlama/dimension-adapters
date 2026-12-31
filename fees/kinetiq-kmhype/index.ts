import { FetchOptions, SimpleAdapter } from "../../adapters/types"
import { CHAIN } from "../../helpers/chains"
import { METRIC } from "../../helpers/metrics"

// https://kinetiq.xyz/docs/contracts
const VALIDATOR_MANAGER_PROXY = "0x3899b60878c742a18A46A31Ad208bddfA19Fd266" // https://hyperevmscan.io/address/0x3899b60878c742a18A46A31Ad208bddfA19Fd266
const EX_MANAGER_PROXY = "0x4ef8bBaceE867eFd6Faa684B30ecD12DF74C4A48" // https://hyperevmscan.io/address/0x4ef8bBaceE867eFd6Faa684B30ecD12DF74C4A48
const EX_MANAGER_BLOCKED_WITHDRAWAL_QUEUE = "0x22850d7cFbA41aE241BE61FC56295Db0C159a4ec" // https://hyperevmscan.io/address/0x22850d7cFbA41aE241BE61FC56295Db0C159a4ec

const abis = {
  "RewardEventReported": "event RewardEventReported(address indexed validator, uint256 amount)",
  "WithdrawalConfirmed": "event WithdrawalConfirmed(address indexed sender, address indexed recipient, uint256 hypeAmount, uint256 hypeFee, uint256 withdrawalId)",
  "BatchQueued": "event BatchQueued(uint256 smid, uint256 ghostShares, uint256 hypeAmount, uint256 hypeFee)",
}

const LABEL_STAKING_REWARDS_TO_HOLDERS = 'Staking Rewards To kmHYPE Holders'
const LABEL_WITHDRAWAL_FEES_TO_TREASURY = 'Withdrawal Fees To Kinetiq Treasury'

const fetch = async (options: FetchOptions) => {
  const { getLogs, createBalances } = options

  const [rewardLogs, withdrawalLogs, batchQueuedLogs] = await Promise.all([
    getLogs({ target: VALIDATOR_MANAGER_PROXY, eventAbi: abis.RewardEventReported }),
    getLogs({ target: EX_MANAGER_PROXY, eventAbi: abis.WithdrawalConfirmed }),
    getLogs({ target: EX_MANAGER_BLOCKED_WITHDRAWAL_QUEUE, eventAbi: abis.BatchQueued }),
  ])

  const stakingRewards = createBalances()
  rewardLogs.forEach((log: any) => stakingRewards.addGasToken(log.amount))

  const withdrawalFees = createBalances()
  const withdrawalFeeLogs = [...withdrawalLogs, ...batchQueuedLogs]
  withdrawalFeeLogs.forEach((log: any) => withdrawalFees.addGasToken(log.hypeFee))

  const dailyFees = createBalances()
  dailyFees.addBalances(stakingRewards, METRIC.STAKING_REWARDS)
  dailyFees.addBalances(withdrawalFees, METRIC.DEPOSIT_WITHDRAW_FEES)

  return {
    dailyFees,
    dailyRevenue: withdrawalFees.clone(1, LABEL_WITHDRAWAL_FEES_TO_TREASURY),
    dailyProtocolRevenue: withdrawalFees.clone(1, LABEL_WITHDRAWAL_FEES_TO_TREASURY),
    dailySupplySideRevenue: stakingRewards.clone(1, LABEL_STAKING_REWARDS_TO_HOLDERS),
  }
}

const methodology = {
  Fees: "Staking rewards earned by kmHYPE holders, plus the 0.1% fee on kmHYPE withdrawals. Excludes Markets.xyz trading fees, tracked in Kinetiq Markets.",
  Revenue: "The 0.1% fee on kmHYPE withdrawals is paid to the Kinetiq treasury.",
  ProtocolRevenue: "The 0.1% fee on kmHYPE withdrawals is paid to the Kinetiq treasury.",
  SupplySideRevenue: "Staking rewards earned by kmHYPE holders.",
}

const breakdownMethodology = {
  Fees: {
    [METRIC.STAKING_REWARDS]: "Rewards earned on HYPE staked in exchange for kmHYPE, after validator commissions. Rewards are recorded when Kinetiq reports them on-chain, usually daily, but missed days are included in the next report.",
    [METRIC.DEPOSIT_WITHDRAW_FEES]: "The 0.1% withdrawal fee is recorded when a direct withdrawal is confirmed or a queued withdrawal is batched for processing.",
  },
  Revenue: {
    [LABEL_WITHDRAWAL_FEES_TO_TREASURY]: methodology.ProtocolRevenue,
  },
  ProtocolRevenue: {
    [LABEL_WITHDRAWAL_FEES_TO_TREASURY]: methodology.ProtocolRevenue,
  },
  SupplySideRevenue: {
    [LABEL_STAKING_REWARDS_TO_HOLDERS]: "All staking rewards after validator commissions accrue to kmHYPE holders.",
  },
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  chains: [CHAIN.HYPERLIQUID],
  fetch,
  start: '2025-12-25', // first RewardEventReported (block 22749503) covers rewards from 2025-12-23
  methodology,
  breakdownMethodology,
}
export default adapter
