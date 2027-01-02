
import { Dependencies, FetchOptions } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { SimpleAdapter } from "../adapters/types";
import { getETHReceived } from "../helpers/token";

// Farms that take the PSM fee in S when users claim gSNAKE: https://snake-finance.gitbook.io/snake-finance-docs/information/contracts
const GSNAKE_REWARD_POOL_OLD = '0xfe6915a0983a304f4d131da635664030da06bcd2' // e.g. 63,500 S to the team EOA in 0x2520338f6f5c1e84049fcbc78b57e7b5307e526add6910c5053dc7e9e228b1b0
const GSNAKE_REWARD_POOL = '0xe6e0a10eb298f0ac4170f2502cf7b201375bbc85' // e.g. 19,429 S to the PSM fund in 0x9d8e310d4080b17bfc82e86a8bef978ac6d1ffa04c7c166f7edf8d16fc530c62

// The two wallets that collect the fee from the farms
const PSM_FUND = '0x7d4c78a4d8a5cbfeec4a3498885749079fab590c' // Safe, on the same contract list
const TEAM_EOA = '0xa906b773bf4e1f5c668eedeed06aa8917057ea7d' // calls collectSonic() on both farms

const PSM_FEES = 'PSM Fees'
const PSM_FEES_TO_TREASURY = 'PSM Fees To Treasury'

const fetch = async (options: FetchOptions) => {
  // Both wallets also receive treasury money back from Silo, Aave, stS and swaps, so only count S sent by the farms
  const psmFees = await getETHReceived({ options, targets: [PSM_FUND, TEAM_EOA], fromSenders: [GSNAKE_REWARD_POOL_OLD, GSNAKE_REWARD_POOL] })

  const dailyFees = psmFees.clone(1, PSM_FEES)
  const dailyRevenue = psmFees.clone(1, PSM_FEES_TO_TREASURY)

  return { dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue.clone() }
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.SONIC],
  start: '2025-02-15',
  dependencies: [Dependencies.ALLIUM],
  methodology: {
    Fees: 'Peg stability (PSM) fees that users pay in S when they claim gSNAKE farm rewards, counted when the team collects them (excludes treasury withdrawals, token sales and the rewards the treasury earns on user LP tokens).',
    Revenue: 'All PSM fees go to the Snake Finance treasury.',
    ProtocolRevenue: 'All PSM fees go to the Snake Finance treasury.',
  },
  breakdownMethodology: {
    Fees: {
      [PSM_FEES]: 'Fees paid in S by users when they claim gSNAKE farm rewards.',
    },
    Revenue: {
      [PSM_FEES_TO_TREASURY]: 'PSM fees collected by the Snake Finance treasury.',
    },
    ProtocolRevenue: {
      [PSM_FEES_TO_TREASURY]: 'PSM fees collected by the Snake Finance treasury.',
    },
  },
}

export default adapter;

