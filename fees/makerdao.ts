/*
Data sources:
- https://info.sky.money/revenue
- https://info.sky.money/buyback

check against:
- https://makerburn.com/#/
*/

import { CHAIN } from "../helpers/chains";
import fetchURL from "../utils/fetchURL";
import { DAY } from "../utils/date";
import { FetchOptions } from "../adapters/types";
import { METRIC } from "../helpers/metrics";

const METRICS = {
  BorrowInterest: 'Loans Stability Fees',
  TokenBuyBack: METRIC.TOKEN_BUY_BACK,
  PSMFees: 'Peg Stability Module Fees',
  LiquidationFees: 'Liquidation Fees',
  SavingRateCost: 'Saving Module Cost (DSM)',
  StakingRewards: 'USDS Staking Rewards',
  StUsdsRateCost: 'stUSDS Savings Rate Cost',
}

// stUSDS (0x99CD4Ec3f88A45940936F469E4bB72A2A701EEB9): savings vault whose deposits fund the Staking Engine ilk LSEV2-SKY-A.
// Its drip() calls vat.suck from the Vow and mints USDS to holders, like sUSDS, but savings_rate_cost only covers the Pot and sUSDS.
// Contract deployed 2025-08-25 (block 23219535); the rate str is non-zero from 2025-10-14 (block 23576585).
const STUSDS_START = '2025-08-25'

// RWA002-A (New Silver) still accrues and repays its 7% Jug duty, but Block Analitica reports 0 revenue for it from 2025-11-25
const RWA002_BA_ZERO_FROM = '2025-11-25'
const RWA002_ILK = '0x5257413030322d41000000000000000000000000000000000000000000000000' // bytes32 'RWA002-A'
// MCD_VAT and MCD_JUG as listed in the Sky ChainLog (0xdA0Ab1e0017DEbCd72Be8599041a2aa3bA7e740F)
const MCD_VAT = '0x35D1b3F3D7966A1DFe207aa4514C12a259A0492B'
const MCD_JUG = '0x19c0976f590D67707E62397C87829d896Dc0f1F1'
const VAT_ILKS_ABI = 'function ilks(bytes32) view returns (uint256 Art, uint256 rate, uint256 spot, uint256 line, uint256 dust)'
const JUG_ILKS_ABI = 'function ilks(bytes32) view returns (uint256 duty, uint256 rho)'
const RAY = 10n ** 27n

const getDay = (ts: number) => new Date(ts * 1000).toISOString().split('T')[0]

async function fetch(options: FetchOptions) {
  const dailyFees = options.createBalances()
  const dailyRevenue = options.createBalances()
  const dailySupplySideRevenue = options.createBalances()
  const dailyProtocolRevenue = options.createBalances()
  const dailyHoldersRevenue = options.createBalances()

  const revenue_data = await fetchURL(`https://info-sky.blockanalitica.com/api/v1/revenue/historic/?start_date=${getDay(options.startTimestamp - 3 * DAY)}&end_date=${getDay(options.endTimestamp + 3 * DAY)}`)
  const buyback_data = await fetchURL(`https://info-sky.blockanalitica.com/buyback/historic/?days_ago=9999&format=json`)

  const staking_rewards_data = await fetchURL(`https://info-sky.blockanalitica.com/farms/0x38e4254bd82ed5ee97cd1c4278faae748d998865/historic/?days_ago=9999`)

  // annualized stUSDS payout at the end of the day: total assets x rate, same basis as savings_rate_cost for the Pot and sUSDS
  let stusds_rate_cost = 0
  if (getDay(options.startOfDay) >= STUSDS_START) {
    const stusds_data = await fetchURL(`https://info-sky.blockanalitica.com/stusds/historic/?days_ago=9999&format=json`)
    const stusdsDayData = stusds_data.historic.find((d: any) => d.date == getDay(options.startOfDay))
    if (!stusdsDayData || stusdsDayData.total == null || stusdsDayData.rate == null) throw new Error(`No stUSDS data for ${getDay(options.startOfDay)}`)
    stusds_rate_cost = Number(stusdsDayData.total) * Number(stusdsDayData.rate)
  }

  // RWA002-A fee accrued in the window: debt at the window end (Art * rate) times the Jug duty (Jug base is 0) compounded over the window
  let rwa002_fee = 0
  if (getDay(options.startOfDay) >= RWA002_BA_ZERO_FROM) {
    const rwa002_data = await fetchURL(`https://info-sky.blockanalitica.com/groups/legacy-rwa/ilks/RWA002-A/historic/?days_ago=9999&format=json`)
    const rwa002DayData = rwa002_data.find((d: any) => d.date == getDay(options.startOfDay))
    if (!rwa002DayData || rwa002DayData.revenue == null) throw new Error(`No RWA002-A data for ${getDay(options.startOfDay)}`)
    if (Number(rwa002DayData.revenue) === 0) {
      const vatIlk = await options.api.call({ target: MCD_VAT, abi: VAT_ILKS_ABI, params: [RWA002_ILK] })
      const jugIlk = await options.api.call({ target: MCD_JUG, abi: JUG_ILKS_ABI, params: [RWA002_ILK] })
      const debt = Number(BigInt(vatIlk.Art) * BigInt(vatIlk.rate) / RAY) / 1e18
      const ratePerSecond = Number(BigInt(jugIlk.duty) - RAY) / 1e27
      rwa002_fee = debt * Math.expm1(Math.log1p(ratePerSecond) * (options.endTimestamp - options.startTimestamp))
    }
  }

  const dayData = revenue_data.find((d: any) => d.date == getDay(options.startOfDay))
  const buybackDayData = buyback_data.bar.find((d: any) => d.date == getDay(options.startOfDay))

  const prevDay = getDay(options.startOfDay - DAY)
  const stakingRewardsDayData = staking_rewards_data.find((d: any) => d.date == getDay(options.startOfDay))
  const stakingRewardsPrevDayData = staking_rewards_data.find((d: any) => d.date == prevDay)
  let staking_reward_amount = 0
  if (stakingRewardsDayData && stakingRewardsPrevDayData) {
    staking_reward_amount = Number(stakingRewardsDayData.total_farmed) - Number(stakingRewardsPrevDayData.total_farmed)
  }
  
  const daily_stability_fee = Number(dayData.stability_fee || 0) / 365 + rwa002_fee
  dailyFees.addUSDValue(daily_stability_fee, METRICS.BorrowInterest);
  dailyFees.addUSDValue(Number(dayData.liquidation_income || 0) / 365, METRICS.LiquidationFees);
  dailyFees.addUSDValue(Number(dayData.psm_fees || 0) / 365, METRICS.PSMFees);
  
  dailySupplySideRevenue.addUSDValue(Number(dayData.savings_rate_cost || 0) / 365, METRICS.SavingRateCost);
  dailySupplySideRevenue.addUSDValue(stusds_rate_cost / 365, METRICS.StUsdsRateCost);
  
  dailyRevenue.addUSDValue(Number(dayData.liquidation_income || 0) / 365, METRICS.LiquidationFees);
  dailyRevenue.addUSDValue(Number(dayData.psm_fees || 0) / 365, METRICS.PSMFees);
  dailyRevenue.addUSDValue(daily_stability_fee - Number(dayData.savings_rate_cost || 0) / 365 - stusds_rate_cost / 365, METRICS.BorrowInterest);
  
  if (buybackDayData) {
    dailyHoldersRevenue.addCGToken('sky', Number(buybackDayData.sky_buyback_24h), METRICS.TokenBuyBack);
  }

  if (stakingRewardsDayData) {
    dailyHoldersRevenue.addCGToken('usds', Number(staking_reward_amount), METRICS.StakingRewards);
  }
  
  const revenueUsd = await dailyRevenue.getUSDValue()
  const holdersRevenueUsd = await dailyHoldersRevenue.getUSDValue()
  dailyProtocolRevenue.addUSDValue(revenueUsd - holdersRevenueUsd)
  
  return {
    dailyFees,
    dailyUserFees: dailyFees,
    dailyRevenue,
    dailyHoldersRevenue,
    dailyProtocolRevenue,
    dailySupplySideRevenue,
  };
};


const adapter = {
  version: 1,
  chains: [CHAIN.ETHEREUM],
  fetch,
  start: '2019-11-13',
  methodology: {
    Fees: "Stability fees charged on DAI/USDS loans, liquidation income from collateral auctions, and PSM (Peg Stability Module) fees from USDC/DAI conversions. RWA002-A (New Silver) stability fees are read on chain from the Vat and Jug on days Block Analitica reports 0 for that vault",
    Revenue: "Fees collected minus savings rate paid to DSR, sUSDS and stUSDS depositors",
    HoldersRevenue: "SKY token buybacks + staking rewards for sky stakers",
    ProtocolRevenue: "Net protocol revenue after subtracting SKY token buybacks",
    SupplySideRevenue: "DAI/USDS paid to DSR and sUSDS depositors, and USDS paid to stUSDS depositors",
  },
  breakdownMethodology: {
    Fees: {
      [METRICS.BorrowInterest]: 'Stability fees charged on DAI/USDS loans',
      [METRICS.PSMFees]: 'Fees from PSM (Peg Stability Module)',
      [METRICS.LiquidationFees]: 'Fees from liquidations income',
    },
    Revenue: {
      [METRICS.BorrowInterest]: 'Stability fees charged on DAI/USDS loans minus savings rate paid to DSR, sUSDS and stUSDS depositors',
      [METRICS.PSMFees]: 'Fees from PSM (Peg Stability Module)',
      [METRICS.LiquidationFees]: 'Fees from liquidations income',
    },
    SupplySideRevenue: {
      [METRICS.SavingRateCost]: 'Savings rate paid to DSR and sUSDS depositors',
      [METRICS.StUsdsRateCost]: 'stUSDS rate paid to stUSDS depositors, whose deposits fund Staking Engine loans',
    },
    HoldersRevenue: {
      [METRICS.TokenBuyBack]: 'SKY tokens buy back from revenue',
      [METRICS.StakingRewards]: 'USDS rewards paid to SKY stakers',
    },
  },
  allowNegativeValue: true, // Expenses can be higher than Daily Fees
}

export default adapter;
