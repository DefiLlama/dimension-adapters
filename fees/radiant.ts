import { Adapter, FetchOptions, } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { Chain } from "../adapters/types";
import { getPositionedLogArgs, PositionedLogArgs } from "../helpers/logs";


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

// A later implementation indexed the address, so the event is read undecoded and the ratio is
// taken from the last data word, which holds it in both shapes.
const OPERATION_EXPENSES_UPDATED = 'event OperationExpensesUpdated(address operationExpenses, uint256 operationExpenseRatio)'

type LogPosition = Pick<PositionedLogArgs, 'blockNumber' | 'logIndex'>
const byPosition = (a: LogPosition, b: LogPosition) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex

// operationExpenseRatio is governance-set and has changed on every chain, so take the share in
// force at the window start plus every in-window update instead of today's value.
const getOpexShares = async (options: FetchOptions, target: string) => {
  const divisor = Number(await options.fromApi.call({ target, abi: 'uint256:RATIO_DIVISOR' }))
  const openingRatio = Number(await options.fromApi.call({ target, abi: 'uint256:operationExpenseRatio' }))
  const updates = await options.getLogs({ target, eventAbi: OPERATION_EXPENSES_UPDATED, entireLog: true, parseLog: false })
  const changes = updates.map((log: any) => ({
    blockNumber: Number(log.blockNumber),
    logIndex: Number(log.logIndex),
    ratio: Number(BigInt(`0x${log.data.slice(-64)}`)),
  }))
  // the opening value sorts before any log in the window
  return [{ blockNumber: -1, logIndex: -1, ratio: openingRatio }, ...changes.sort(byPosition)].map(({ ratio, ...position }) => {
    if (ratio >= divisor) throw new Error(`Radiant ${options.chain}: operationExpenseRatio ${ratio} leaves no locker share of RATIO_DIVISOR ${divisor}`)
    return { ...position, share: ratio / divisor }
  })
}

const fetch = async (options: FetchOptions) => {
  const target = address[options.chain]
  const transfers = await getPositionedLogArgs(options, { target, eventAbi: 'event NewTransferAdded (address indexed asset, uint256 lpUsdValue)' })
  const dailyFees = options.createBalances()
  const dailyHoldersRevenue = options.createBalances()                           // forwarded to dLP lockers
  const dailyProtocolRevenue = options.createBalances()                          // operationExpense treasury
  const opexShares = transfers.length ? await getOpexShares(options, target) : []

  for (const log of transfers) {
    const { share } = opexShares.filter((opexShare) => byPosition(opexShare, log) < 0).at(-1)!
    const lockerShare = Number(log.lpUsdValue) / 1e18
    // lpUsdValue is (1 - share) of the platform fee; gross up to recover the cut taken before the event
    const treasuryShare = lockerShare * share / (1 - share)
    dailyFees.addUSDValue(lockerShare + treasuryShare, PLATFORM_FEES)
    dailyHoldersRevenue.addUSDValue(lockerShare, TO_LOCKERS)
    dailyProtocolRevenue.addUSDValue(treasuryShare, TO_TREASURY)
  }

  const dailyRevenue = options.createBalances()                                  // whole platform fee is protocol revenue
  dailyRevenue.addBalances(dailyProtocolRevenue)
  dailyRevenue.addBalances(dailyHoldersRevenue)

  return { dailyFees, dailyRevenue, dailyProtocolRevenue, dailyHoldersRevenue }
}

// Governance set the treasury share through OperationExpensesUpdated on each chain; the rest goes to dLP lockers.
const TREASURY_SHARE_HISTORY = "Radiant governance sets this share and has changed it: on Arbitrum 0% at launch, 15% from 2023-04-22, 20% from 2024-01-25 and 40% from 2025-05-07; on BSC 0% at launch, 20% from 2023-04-25 and 40% from 2025-05-07; on Ethereum 0% at launch, 15% from 2023-11-30, 20% from 2024-01-25 and 40% from 2025-05-13; on Base 20% at launch, 0% from 2024-07-18, 20% from 2024-09-03 and 40% from 2025-05-21."
const LOCKER_SHARE_HISTORY = "Lockers get whatever is left after the operation expenses share, so 60% on every chain since May 2025 and more before that. " + TREASURY_SHARE_HISTORY

const methodology = {
  Fees: "Platform fees collected by Radiant (reserve-factor cut of borrow interest) and routed through MiddleFeeDistribution.",
  Revenue: "All platform fees are kept by the protocol (split between the operationExpenses treasury and dLP lockers).",
  ProtocolRevenue: "Share of platform fees sent to the Radiant operationExpenses treasury. " + TREASURY_SHARE_HISTORY,
  HoldersRevenue: "Platform fees left after the operationExpenses share, forwarded to MultiFeeDistribution and distributed to dLP lockers.",
}

const breakdownMethodology = {
  Fees: {
    [PLATFORM_FEES]: "The fee Radiant charges on the interest its borrowers pay, before it is split. Interest kept by lenders is not part of this.",
  },
  Revenue: {
    [TO_TREASURY]: "The part of Radiant's fee on borrow interest that pays operation expenses. " + TREASURY_SHARE_HISTORY,
    [TO_LOCKERS]: "The part of Radiant's fee on borrow interest that is paid to dLP lockers. " + LOCKER_SHARE_HISTORY,
  },
  ProtocolRevenue: {
    [TO_TREASURY]: "Radiant's fee on borrow interest that goes to the operation expenses treasury. " + TREASURY_SHARE_HISTORY,
  },
  HoldersRevenue: {
    [TO_LOCKERS]: "Radiant's fee on borrow interest that is distributed to dLP lockers. " + LOCKER_SHARE_HISTORY,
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
