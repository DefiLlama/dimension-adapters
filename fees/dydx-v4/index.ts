import { Dependencies, FetchOptions, SimpleAdapter } from '../../adapters/types'
import { httpGet } from '../../utils/fetchURL'
import { METRIC } from '../../helpers/metrics'
import { queryAllium } from '../../helpers/allium'

interface IFees {
  day: string
  sum_tradingfeecollection: string
}

const MEGAVAULT_SHARE = 'Trading Fees To MegaVault'
const TREASURY_SHARE = 'Trading Fees To Treasury SubDAO'
const AFFILIATE_SHARE = 'Trading Fees To Affiliates And Order Routers'

// revshare recipients of every fill (governance proposals 182, 225, 231, 313); affiliates and order routers are paid the rest of the fee
const FEE_COLLECTOR = 'dydx17xpfvakm2amg962yls6f84z3kell8c5leqdyt2' // fee_collector module, paid out to stakers (community_tax is 0)
const MEGAVAULT = 'dydx18tkxrnrkqc2t0lr3zxr5g6a4hdvqksylxqje4r'
const TREASURY_SUBDAO = 'dydx1krs9h56jyudaytdwjyqk42x82650nhmfhhj0p9'
const BUYBACK = 'dydx1zc0jd76vfluauk6pc6rsq5dkwyjz9h8uqgppj6'

const fetch = async (options: FetchOptions) => {
  const url = 'https://public-dydx-api.numia.xyz/dydx/transparency/trading-fees'
  const res = await httpGet(url)
  const rows: IFees[] = Object.values(res)
  const day = rows.find((i) => i.day?.startsWith(options.dateString))
  if (!day) throw new Error(`Numia has no trading fees for ${options.dateString}`)
  const grossFees = parseFloat(day.sum_tradingfeecollection)

  const payouts = await queryAllium(`
    SELECT recipient, SUM(TRY_TO_NUMBER(REGEXP_SUBSTR(amount, '^[0-9]+'))) / 1e6 AS usdc
    FROM (
      SELECT transaction_hash, message_index, event_index,
        MAX(CASE WHEN key = 'recipient' THEN value END) AS recipient,
        MAX(CASE WHEN key = 'amount' THEN value END) AS amount
      FROM dydx.raw.event_attributes
      WHERE event_type = 'transfer'
        AND message_action = '/dydxprotocol.clob.MsgProposedOperations'
        AND block_timestamp >= TO_TIMESTAMP_NTZ(${options.startTimestamp})
        AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp})
      GROUP BY 1, 2, 3
    )
    WHERE recipient IN ('${FEE_COLLECTOR}', '${MEGAVAULT}', '${TREASURY_SUBDAO}', '${BUYBACK}')
    GROUP BY 1
  `)
  const paidTo = (address: string): number => payouts.find((i: any) => i.recipient === address)?.usdc ?? 0
  const stakers = paidTo(FEE_COLLECTOR)
  const megavault = paidTo(MEGAVAULT)
  const treasury = paidTo(TREASURY_SUBDAO)
  const buyback = paidTo(BUYBACK)
  if (grossFees && !stakers) throw new Error(`Allium has no dYdX fee payouts for ${options.dateString}`)
  const affiliates = grossFees - stakers - megavault - treasury - buyback
  if (affiliates < -1) throw new Error(`dYdX fee payouts exceed Numia gross fees by ${-affiliates} on ${options.dateString}`)

  const dailyFees = options.createBalances()
  const dailyHoldersRevenue = options.createBalances()
  const dailyProtocolRevenue = options.createBalances()
  const dailySupplySideRevenue = options.createBalances()
  dailyFees.addUSDValue(grossFees, METRIC.TRADING_FEES)
  dailyHoldersRevenue.addUSDValue(stakers, METRIC.STAKING_REWARDS)
  if (buyback) dailyHoldersRevenue.addUSDValue(buyback, METRIC.TOKEN_BUY_BACK)
  if (treasury) dailyProtocolRevenue.addUSDValue(treasury, TREASURY_SHARE)
  if (megavault) dailySupplySideRevenue.addUSDValue(megavault, MEGAVAULT_SHARE)
  if (affiliates > 0) dailySupplySideRevenue.addUSDValue(affiliates, AFFILIATE_SHARE)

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
  Revenue: "Trading fees paid to DYDX stakers, the DYDX buyback account and the dYdX Treasury SubDAO; excludes the fees paid to MegaVault, affiliates and order routers",
  ProtocolRevenue: "Trading fees sent to the dYdX Treasury SubDAO: 10% of fees after affiliate and order router payouts from 16 November 2024, 5% since 14 November 2025",
  HoldersRevenue: "Trading fees paid to DYDX stakers as staking rewards plus the fees sent to the buyback account that buys DYDX. Of fees after affiliate and order router payouts: 100% to stakers before 16 November 2024, 40% to stakers from 16 November 2024, 40% to stakers and 12.5% to buybacks from 12 March 2025, 40% and 25% from 25 March 2025, 15% and 75% since 14 November 2025",
  SupplySideRevenue: "Trading fees paid to MegaVault depositors (of fees after affiliate and order router payouts: 50% from 16 November 2024, 37.5% from 12 March 2025, 25% from 25 March 2025, 5% since 14 November 2025) plus the revenue share paid to affiliates and order routers",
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
    [AFFILIATE_SHARE]: "Share of trading fees paid to affiliates who referred the trader and to order routers (front ends) that routed the order",
  },
}

const adapter: SimpleAdapter = {
  version: 1, // Numia publishes gross trading fees per UTC day only, so the fee split can't run hourly
  chains: ['dydx'],
  fetch,
  start: '2023-11-12',
  dependencies: [Dependencies.ALLIUM],
  methodology,
  breakdownMethodology
}

export default adapter
