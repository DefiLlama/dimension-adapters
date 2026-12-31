import { Dependencies, FetchOptions, SimpleAdapter, FetchV2 } from "../../adapters/types";
import { CONFIG_FLUID, FLUID_METRICS } from "./config";
import { getDailyFees } from "./fees";
import { getDailyLiquidationFees } from "./liquidations";
import { getDailyRevenue, getDailyHoldersRevenue } from "./revenue";
import { CHAIN } from "../../helpers/chains";
import { getJupLendRevenueSplit, queryJupLendRows } from "../jupiter-lend";
import { fetchSui } from "./sui";

const fetch: FetchV2 = async (options: FetchOptions) => {
  const [dailyFees, dailyRevenue, dailyHoldersRevenue, liquidationFees] = await Promise.all([
    getDailyFees(options),
    getDailyRevenue(options),
    getDailyHoldersRevenue(options),
    getDailyLiquidationFees(options),
  ])

  const dailyFeesUSD = await dailyFees.getUSDValue()
  const dailyRevenueUSD = await dailyRevenue.getUSDValue()
  
  const dailySupplySideRevenue = options.createBalances()
  dailySupplySideRevenue.addUSDValue(dailyFeesUSD - dailyRevenueUSD, FLUID_METRICS.BorrowInterestToLenders)

  // added after the lenders' share is computed: liquidators take the whole liquidation fee
  dailyFees.addBalances(liquidationFees, FLUID_METRICS.LiquidationFees)
  dailySupplySideRevenue.addBalances(liquidationFees, FLUID_METRICS.LiquidationFeesToLiquidators)

  return {
    dailyFees,
    dailyRevenue,
    dailySupplySideRevenue,
    dailyHoldersRevenue,
    dailyProtocolRevenue: dailyRevenue,
  }
}

// Revenu share from Jupiter Lend
const fetchSolana: FetchV2 = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();

  // get JupLend revenue, same rows as fees/jupiter-lend. It throws until Jupiter's MV has the whole day.
  const data = await queryJupLendRows(options);
  // Fluid's share of the reserve cut: 50%, 45% in the Bitwise x Ethena market
  const fluidShare = data.reduce((sum, row) => sum + (row.daily_revenue_usd || 0) * getJupLendRevenueSplit(row).fluid, 0);
  dailyFees.addUSDValue(fluidShare, FLUID_METRICS.RevenueShareFromJupLend);
  
  return {
    dailyFees,
    dailyRevenue: dailyFees,
    dailyProtocolRevenue: dailyFees,
    dailyHoldersRevenue: 0,
    dailySupplySideRevenue: 0,
  }
}

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  adapter: {
    ...CONFIG_FLUID,
    [CHAIN.SOLANA]: {
      fetch: fetchSolana,
      start: '2025-08-05',
    },
    [CHAIN.SUI]: {
      fetch: fetchSui,
      start: '2026-11-05', // Liquidity layer TokenReserve objects exist from this day (Sui GraphQL, checkpoint 342000000)
    },
  },
  methodology: {
    Fees: "Interest paid by borrowers on Fluid, liquidation fees (not counted on Solana and Sui) + revenue share from JupLend",
    Revenue: "Percentage of interest going to treasury",
    ProtocolRevenue: "Percentage of interest going to treasury",
    SupplySideRevenue: "Percentage of interest are distributed to lenders, and liquidation fees (not counted on Solana and Sui) go to liquidators.",
    HoldersRevenue: "Token buyback from the treasury",
  },
  breakdownMethodology: {
    Fees: {
      [FLUID_METRICS.BorrowInterest]: "All interests paid by borrowers.",
      [FLUID_METRICS.RevenueShareFromJupLend]: "Revenue share from JupLend.",
      [FLUID_METRICS.LiquidationFees]: "Collateral that liquidated borrowers lose above the debt it repays.",
    },
    Revenue: {
      [FLUID_METRICS.BorrowInterestToTreasury]: "Percentage of interest going to treasury.",
      [FLUID_METRICS.RevenueShareFromJupLend]: "Revenue share from JupLend.",
    },
    ProtocolRevenue: {
      [FLUID_METRICS.BorrowInterestToTreasury]: "Percentage of interest going to treasury.",
      [FLUID_METRICS.RevenueShareFromJupLend]: "Revenue share from JupLend.",
    },
    SupplySideRevenue: {
      [FLUID_METRICS.BorrowInterestToLenders]: "Amount of interests are distributed to lenders.",
      [FLUID_METRICS.LiquidationFeesToLiquidators]: "All liquidation fees go to liquidators.",
    },
    HoldersRevenue: {
      [FLUID_METRICS.TokenBuyBack]: "FLUID token buyback from the treasury.",
    },
  },
  dependencies: [Dependencies.DUNE],
  isExpensiveAdapter: true,
}

export default adapter