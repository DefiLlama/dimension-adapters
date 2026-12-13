import { ChainBlocks, FetchOptions, SimpleAdapter } from '../../adapters/types'
import { httpGet } from '../../utils/fetchURL'
import { METRIC } from '../../helpers/metrics'
import { CHAIN } from '../../helpers/chains'

interface IFees {
  day: string
  sum_tradingfeecollection: string
}

const MEGAVAULT_SHARE = 'Trading Fees To MegaVault'
const TREASURY_SHARE = 'Trading Fees To Treasury SubDAO'

// Shares are the share_ppm of each passed MsgUpdateUnconditionalRevShareConfig, applied from the first full
// UTC day after its voting_end_time; the rest goes to DYDX stakers (community_tax is 0). On chain they are
// taken after the affiliate and order router shares, but Numia only publishes the gross pot, so they are
// applied to gross fees here.
const PPM = 1_000_000
const REV_SHARE_SCHEDULE = [
  { from: '2025-11-14', megavault: 50000, treasury: 50000, buyback: 750000 },   // proposal 313, executed 2025-11-13 12:20 UTC, the live config
  { from: '2025-03-25', megavault: 250000, treasury: 100000, buyback: 250000 }, // proposal 231, executed 2025-03-24 08:51 UTC
  { from: '2025-03-12', megavault: 375000, treasury: 100000, buyback: 125000 }, // proposal 225, executed 2025-03-11 00:51 UTC
  { from: '2024-11-16', megavault: 500000, treasury: 100000, buyback: 0 },      // proposal 182, executed 2024-11-15 14:25 UTC
  { from: '2023-11-12', megavault: 0, treasury: 0, buyback: 0 },               // no rev share before proposal 182, stakers took the whole pot
]

const getRevShare = (dateString: string) => {
  const { megavault, treasury, buyback } = REV_SHARE_SCHEDULE.find((i) => dateString >= i.from)!
  return { megavault, treasury, buyback, stakers: PPM - megavault - treasury - buyback }
}

const fetch = async (options: FetchOptions) => {
  const url = 'https://public-dydx-api.numia.xyz/dydx/transparency/trading-fees'
  const res = await httpGet(url)
  delete res['latestTen']
  const item: IFees[] = Object.values(res)
  const dailyFeesAmount = item.find((i) => i.day.split(' ')[0] === options.dateString)?.sum_tradingfeecollection
  const dailyFeesNum = dailyFeesAmount ? parseFloat(dailyFeesAmount) : undefined

  const dailyFees = options.createBalances()
  const dailyHoldersRevenue = options.createBalances()
  const dailyProtocolRevenue = options.createBalances()
  const dailySupplySideRevenue = options.createBalances()
  if (dailyFeesNum) {
    const { megavault, treasury, buyback, stakers } = getRevShare(options.dateString)
    dailyFees.addUSDValue(dailyFeesNum, METRIC.TRADING_FEES)
    dailyHoldersRevenue.addUSDValue((dailyFeesNum * stakers) / PPM, METRIC.STAKING_REWARDS)
    // the other three shares only exist once governance created them, so no empty label before that
    if (buyback) dailyHoldersRevenue.addUSDValue((dailyFeesNum * buyback) / PPM, METRIC.TOKEN_BUY_BACK)
    if (treasury) dailyProtocolRevenue.addUSDValue((dailyFeesNum * treasury) / PPM, TREASURY_SHARE)
    if (megavault) dailySupplySideRevenue.addUSDValue((dailyFeesNum * megavault) / PPM, MEGAVAULT_SHARE)
  }

  const dailyRevenue = dailyHoldersRevenue.clone()
  dailyRevenue.addBalances(dailyProtocolRevenue)

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue,
    dailyHoldersRevenue,
    dailySupplySideRevenue,
  }
}

const methodology = {
  Fees: "All trading fees collected from perpetual futures trades on dYdX v4",
  Revenue: "Trading fees left after the MegaVault share: 100% before 16 November 2024, 50% from 16 November 2024, 62.5% from 12 March 2025, 75% from 25 March 2025 and 95% since 14 November 2025. Shares are applied to gross trading fees, while on chain they are taken after affiliate and order router payouts, so these figures are an upper bound",
  ProtocolRevenue: "Share of trading fees sent to the dYdX Treasury SubDAO: 10% from 16 November 2024 and 5% since 14 November 2025",
  HoldersRevenue: "Trading fees paid to DYDX stakers as staking rewards plus the fees used to buy DYDX back: 100% to stakers before 16 November 2024, 40% to stakers from 16 November 2024, 40% to stakers and 12.5% to buybacks from 12 March 2025, 40% and 25% from 25 March 2025, 15% and 75% since 14 November 2025. Shares are applied to gross trading fees, while on chain they are taken after affiliate and order router payouts, so these figures are an upper bound",
  SupplySideRevenue: "Share of trading fees paid to MegaVault depositors: 50% from 16 November 2024, 37.5% from 12 March 2025, 25% from 25 March 2025 and 5% since 14 November 2025",
}

const breakdownMethodology = {
  Fees: {
    [METRIC.TRADING_FEES]: "Fees paid by traders on perpetual futures positions including taker fees, maker fees, and liquidation fees"
  },
  Revenue: {
    [METRIC.STAKING_REWARDS]: "Share of trading fees distributed to DYDX token stakers",
    [METRIC.TOKEN_BUY_BACK]: "Share of trading fees sent to the buyback account that buys DYDX back",
    [TREASURY_SHARE]: "Share of trading fees sent to the dYdX Treasury SubDAO",
  },
  ProtocolRevenue: {
    [TREASURY_SHARE]: "Share of trading fees sent to the dYdX Treasury SubDAO",
  },
  HoldersRevenue: {
    [METRIC.STAKING_REWARDS]: "Share of trading fees distributed to DYDX token stakers via the staking rewards mechanism",
    [METRIC.TOKEN_BUY_BACK]: "Share of trading fees sent to the buyback account that buys DYDX back",
  },
  SupplySideRevenue: {
    [MEGAVAULT_SHARE]: "Share of trading fees paid to the depositors of MegaVault, the USDC liquidity vault that market makes on dYdX",
  },
}

const adapter: SimpleAdapter = {
  version: 1,
  chains: ['dydx'],
  fetch,
  start: '2023-11-12',
  methodology,
  breakdownMethodology
}

export default adapter
