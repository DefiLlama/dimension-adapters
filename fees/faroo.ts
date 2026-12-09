import ADDRESSES from "../helpers/coreAssets.json"
import { FetchOptions, SimpleAdapter } from "../adapters/types"
import { CHAIN } from "../helpers/chains"
import { METRIC } from "../helpers/metrics"

// stPROS Oracle proxy
const ORACLE = '0x051713fd66845a13bf23baca008c5c22c27ccb58'
const WPROS = ADDRESSES.pharos.WPROS

const TOKEN_AMOUNT_UPDATED = 'event TokenAmountUpdated(address indexed token, uint256 addedAmount, uint256 newTokenAmount)'
const COMMISSION_MINTED = 'event CommissionMinted(address indexed token, address indexed vToken, address indexed account, uint256 tokenAmount, uint256 vTokenAmount)'

const STAKING_REWARDS_TO_HOLDERS = 'Staking Rewards To stPROS Holders'
const STAKING_REWARDS_COMMISSION = 'Staking Rewards Commission To Treasury'

// RPC range splits can return a log twice
const uniqueLogs = (logs: any[]) => {
  const byKey = new Map<string, any>()
  for (const log of logs) {
    const index = log.logIndex ?? log.index
    if (index === undefined) throw new Error(`Faroo: log without an index in tx ${log.transactionHash}`)
    byKey.set(`${log.transactionHash.toLowerCase()}-${index}`, log)
  }
  return [...byKey.values()]
}

const assertWpros = (log: any) => {
  if (log.args.token.toLowerCase() !== WPROS) throw new Error(`Faroo Oracle event for unexpected token ${log.args.token} in tx ${log.transactionHash}`)
}

const fetch = async (options: FetchOptions) => {
  const reports = uniqueLogs(await options.getLogs({ target: ORACLE, eventAbi: TOKEN_AMOUNT_UPDATED, onlyArgs: false }))
  const commissions = uniqueLogs(await options.getLogs({ target: ORACLE, eventAbi: COMMISSION_MINTED, onlyArgs: false }))

  let rewards = 0n
  for (const log of reports) {
    assertWpros(log)
    rewards += BigInt(log.args.addedAmount)
  }
  // the commission is minted out of the reported rewards
  let commission = 0n
  for (const log of commissions) {
    assertWpros(log)
    commission += BigInt(log.args.tokenAmount)
  }

  const dailyFees = options.createBalances()
  const dailyRevenue = options.createBalances()
  const dailySupplySideRevenue = options.createBalances()
  dailyFees.add(WPROS, rewards, METRIC.STAKING_REWARDS)
  dailyRevenue.add(WPROS, commission, STAKING_REWARDS_COMMISSION)
  dailySupplySideRevenue.add(WPROS, rewards - commission, STAKING_REWARDS_TO_HOLDERS)

  return { dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue.clone(), dailySupplySideRevenue }
}

const methodology = {
  Fees: 'Pharos staking rewards earned on PROS staked through Faroo, counted when they are reported to the stPROS Oracle and added to the PROS backing stPROS.',
  Revenue: "Faroo's commission on reported staking rewards (10% since launch), minted to its treasury as new stPROS.",
  ProtocolRevenue: "Faroo's commission on reported staking rewards (10% since launch), minted to its treasury as new stPROS.",
  SupplySideRevenue: 'Reported staking rewards left after the commission, passed to stPROS holders through a higher stPROS exchange rate.',
}

const breakdownMethodology = {
  Fees: {
    [METRIC.STAKING_REWARDS]: 'Pharos staking rewards claimed by the Faroo staking proxies and reported to the stPROS Oracle.',
  },
  Revenue: {
    [STAKING_REWARDS_COMMISSION]: "Faroo's commission on each reward report, minted as stPROS to its commission account.",
  },
  ProtocolRevenue: {
    [STAKING_REWARDS_COMMISSION]: "Faroo's commission on each reward report, minted as stPROS to its commission account.",
  },
  SupplySideRevenue: {
    [STAKING_REWARDS_TO_HOLDERS]: 'Reported staking rewards left after the commission, which raise the PROS value of every stPROS.',
  },
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.PHAROS],
  // first reward report
  start: '2026-10-29',
  methodology,
  breakdownMethodology,
}

export default adapter
