import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { OPHIS_COVERAGE, fetchOphisChainDay, getOphisChainConfig } from "../../helpers/ophis";

const OPHIS_FEES = "Ophis swap fees";
const OPHIS_REVENUE = "Ophis protocol revenue";
const COW_HOSTED_SHARE = "CoW Protocol hosted-chain share";

const fetch = async (options: FetchOptions) => {
  const row = await fetchOphisChainDay(options);
  if (row === null) return {};
  if (row && (row.feesUsd === null || row.revenueUsd === null))
    throw new Error(`ophis: incomplete fee attribution for ${options.chain} on ${options.dateString}`);
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  dailyFees.addUSDValue(row?.feesUsd ?? 0, OPHIS_FEES);
  dailyRevenue.addUSDValue(row?.revenueUsd ?? 0, OPHIS_REVENUE);
  dailySupplySideRevenue.addUSDValue(row?.supplySideRevenueUsd ?? 0, COW_HOSTED_SHARE);

  return {
    dailyFees,
    dailyUserFees: dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  };
};

// Fee policy and hosted-chain share sources:
// https://github.com/ophis-fi/ophis/blob/main/apps/rebate-indexer/src/stats-page.ts
// https://github.com/ophis-fi/ophis/blob/main/apps/rebate-indexer/src/earnings.ts
const methodology = {
  Fees: "Ophis fees assessed on successfully settled Ophis-attributed fills, including base and capped price-improvement fees. On native Solana the base rate is 1 bp for recognized stablecoin pairs and SOL/stablecoin pairs, or 5 bps on other pairs. Uses the executed fee in its actual mint and excludes network fees, execution costs and account rent. EVM uses the Ophis settlement ledger. Solana fees are read from finalized receipts or the matching public orderbook fill and valued at settlement. " + OPHIS_COVERAGE,
  Revenue: "Ophis fees after the upstream settlement share. CoW-hosted chains deduct CoW Protocol's 25% share. Ophis-operated settlements, including native Solana, have no CoW deduction. This series is before separate affiliate or rebate payouts. " + OPHIS_COVERAGE,
  ProtocolRevenue: "Ophis fees after the upstream settlement share, before separate affiliate or rebate payouts. " + OPHIS_COVERAGE,
  SupplySideRevenue: "CoW Protocol's 25% share of Ophis fees on CoW-hosted chains; zero on Ophis-operated chains. " + OPHIS_COVERAGE,
};

const breakdownMethodology = {
  Fees: {
    [OPHIS_FEES]: "Base and capped price-improvement fees assessed on successfully settled Ophis fills.",
  },
  Revenue: {
    [OPHIS_REVENUE]: "Ophis fees after the hosted-chain share, before separate affiliate or rebate payouts.",
  },
  ProtocolRevenue: {
    [OPHIS_REVENUE]: "Ophis fees after the hosted-chain share, before separate affiliate or rebate payouts.",
  },
  SupplySideRevenue: {
    [COW_HOSTED_SHARE]: "CoW Protocol's share on CoW-hosted chains.",
  },
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  methodology,
  breakdownMethodology,
  adapter: getOphisChainConfig(),
};

export default adapter;
