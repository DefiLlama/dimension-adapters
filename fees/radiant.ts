import { Adapter, FetchOptions, } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { Chain } from "../adapters/types";


type TAddress = {
  [l: string | Chain]: string;
}

// Radiant MiddleFeeDistribution (proxy) on each chain. It collects the protocol's
// platform fees, transfers `operationExpenseRatio` of them to the operationExpenses
// treasury (protocol revenue), then forwards the remainder to MultiFeeDistribution
// for dLP lockers and emits NewTransferAdded with that remaining (post-cut) amount.
const address: TAddress = {
  [CHAIN.ARBITRUM]: '0xE10997B8d5C6e8b660451f61accF4BBA00bc901f',
  [CHAIN.BSC]: '0xcebdff400A23E5Ad1CDeB11AfdD0087d5E9dFed8',
  [CHAIN.ETHEREUM]: '0x28E395a54a64284DBA39652921Cd99924f4e3797',
  [CHAIN.BASE]: '0xC49b4D1e6CbbF4cAEf542f297449696d8B47E411'
}

const PLATFORM_FEES = 'Borrow Interest Platform Fees'
const TO_TREASURY = 'Borrow Interest Platform Fees To Operation Expenses'
const TO_LOCKERS = 'Borrow Interest Platform Fees To dLP Lockers'

// RATIO_DIVISOR on the MiddleFeeDistribution proxy, 10000 on every chain
const RATIO_DIVISOR = 10000

const fetch = async (options: FetchOptions) => {
  const target = address[options.chain]
  const logs = await options.getLogs({ target, eventAbi: 'event NewTransferAdded (address indexed asset, uint256 lpUsdValue)' })
  // governance-set (0-20% until May 2025, 40% since); changed 11 times across all chains, so read once per window
  const opexShare = Number(await options.api.call({ target, abi: 'uint256:operationExpenseRatio' })) / RATIO_DIVISOR

  // lpUsdValue is emitted after the operation expenses cut, so it is the lockers' share
  const lockerUsd = logs.reduce((sum, log) => sum + Number(log.lpUsdValue) / 1e18, 0)
  const treasuryUsd = lockerUsd * opexShare / (1 - opexShare)

  const dailyFees = options.createBalances()
  const dailyRevenue = options.createBalances()
  const dailyProtocolRevenue = options.createBalances()
  const dailyHoldersRevenue = options.createBalances()
  dailyFees.addUSDValue(lockerUsd + treasuryUsd, PLATFORM_FEES)
  dailyRevenue.addUSDValue(treasuryUsd, TO_TREASURY)
  dailyRevenue.addUSDValue(lockerUsd, TO_LOCKERS)
  dailyProtocolRevenue.addUSDValue(treasuryUsd, TO_TREASURY)
  dailyHoldersRevenue.addUSDValue(lockerUsd, TO_LOCKERS)

  return { dailyFees, dailyRevenue, dailyProtocolRevenue, dailyHoldersRevenue }
}

const methodology = {
  Fees: "Platform fees collected by Radiant (reserve-factor cut of borrow interest) and routed through MiddleFeeDistribution.",
  Revenue: "All platform fees are kept by the protocol (split between the operationExpenses treasury and dLP lockers).",
  ProtocolRevenue: "Share of platform fees sent to the Radiant operationExpenses treasury: 40% on every chain since May 2025, 0-20% before, set by Radiant governance.",
  HoldersRevenue: "Platform fees left after the operationExpenses share, forwarded to MultiFeeDistribution and distributed to dLP lockers: 60% since May 2025, 80-100% before.",
}

const breakdownMethodology = {
  Fees: {
    [PLATFORM_FEES]: "The fee Radiant charges on the interest its borrowers pay, before it is split. Interest kept by lenders is not part of this.",
  },
  Revenue: {
    [TO_TREASURY]: "The part of Radiant's fee on borrow interest that pays operation expenses: 40% since May 2025, 0-20% before.",
    [TO_LOCKERS]: "The part of Radiant's fee on borrow interest that is paid to dLP lockers: 60% since May 2025, 80-100% before.",
  },
  ProtocolRevenue: {
    [TO_TREASURY]: "Radiant's fee on borrow interest that goes to the operation expenses treasury: 40% since May 2025, 0-20% before.",
  },
  HoldersRevenue: {
    [TO_LOCKERS]: "Radiant's fee on borrow interest that is distributed to dLP lockers: 60% since May 2025, 80-100% before.",
  },
}

const adapter: Adapter = {
  fetch, methodology, breakdownMethodology,
  version: 2,
  pullHourly: true,
  adapter: {
    [CHAIN.ARBITRUM]: { start: '2023-03-18', },
    [CHAIN.BSC]: { start: '2023-03-26', },
    [CHAIN.ETHEREUM]: { start: '2023-11-01', },
    [CHAIN.BASE]: { start: '2024-06-28', },
  }
}

export default adapter;
