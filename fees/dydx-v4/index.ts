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

// dYdX governance pays named accounts a share of the trading fee pot through the revshare module
// (MsgUpdateUnconditionalRevShareConfig), and what is left goes to the distribution module, which pays it
// all out as DYDX staking rewards because community_tax is 0. The recipients are MegaVault
// dydx18tkxrnrkqc2t0lr3zxr5g6a4hdvqksylxqje4r, Treasury SubDAO dydx1krs9h56jyudaytdwjyqk42x82650nhmfhhj0p9
// and, since proposal 225, the DYDX buyback account dydx1zc0jd76vfluauk6pc6rsq5dkwyjz9h8uqgppj6.
// The numbers below are the share_ppm of each passed proposal, read from
// https://dydx-rest.publicnode.com/cosmos/gov/v1/proposals/<id>, and a proposal applies from the first
// full UTC day after it executed at its voting_end_time, so the execution day keeps the older shares.
// On chain each share is taken from what is left of the pot after the affiliate and order router rev
// shares, while the Numia figure used here is the gross pot before them: the block results of 2026-12-12
// give 3284.57 gross, 667.94 to affiliates and order routers and 2616.63 left to split four ways. Numia
// publishes no breakdown to net that out, so the shares below are applied to the gross pot.
const PPM = 1_000_000
const BEFORE_REV_SHARE = { from: '2023-11-12', megavault: 0, treasury: 0, buyback: 0 }
const REV_SHARE_SCHEDULE = [
  { from: '2025-11-14', megavault: 50000, treasury: 50000, buyback: 750000 },   // proposal 313, executed 2025-11-13 12:20 UTC, the live config
  { from: '2025-03-25', megavault: 250000, treasury: 100000, buyback: 250000 }, // proposal 231, executed 2025-03-24 08:51 UTC
  { from: '2025-03-12', megavault: 375000, treasury: 100000, buyback: 125000 }, // proposal 225, executed 2025-03-11 00:51 UTC
  { from: '2024-11-16', megavault: 500000, treasury: 100000, buyback: 0 },      // proposal 182, executed 2024-11-15 14:25 UTC
  BEFORE_REV_SHARE,                                                             // no rev share before proposal 182, stakers took the whole pot
]

const getRevShare = (dateString: string) => {
  const { megavault, treasury, buyback } = REV_SHARE_SCHEDULE.find((i) => dateString >= i.from) ?? BEFORE_REV_SHARE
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
  Revenue: "Trading fees left after the MegaVault share: 100% before 16 November 2024, 50% from 16 November 2024, 62.5% from 12 March 2025, 75% from 25 March 2025 and 95% since 14 November 2025",
  ProtocolRevenue: "Share of trading fees sent to the dYdX Treasury SubDAO: 10% from 16 November 2024 and 5% since 14 November 2025",
  HoldersRevenue: "Trading fees paid to DYDX stakers as staking rewards plus the fees used to buy DYDX back: 100% to stakers before 16 November 2024, 40% to stakers from 16 November 2024, 40% to stakers and 12.5% to buybacks from 12 March 2025, 40% and 25% from 25 March 2025, 15% and 75% since 14 November 2025",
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
