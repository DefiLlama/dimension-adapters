import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import * as sdk from "@defillama/sdk";

// Addresses: https://docs.superstate.com/investors/smart-contracts
const APRIME: Record<string, string> = {
  [CHAIN.ETHEREUM]: "0x7938a8f2E1aD8abbA8eE11D55d15B835Ca71D43F",
  [CHAIN.TEMPO]: "0x20c000000000000000000000AD67390b0a49d632",
};
// Solana mint 9qmge23oBaRSZSRvTQnHkD1NX24QwgmCVhZKTxN6UNLe holds 0.5 APRIME; skipped as dust.
// Tempo RedStone feed, decimals() = 8
const APRIME_REDSTONE_ORACLE = "0x17B0887c92575b147AcB34F2Ce63071b0D8841fb";
// 0.15% annual management fee: https://superstate.com/assets/aprime
const MANAGEMENT_FEE = 0.0015;
const TOKEN_DECIMALS = 1e6;
const NAV_DECIMALS = 1e8;
const NAV_YIELD = METRIC.ASSETS_YIELDS;
const MANAGEMENT_FEES = METRIC.MANAGEMENT_FEES;
const NAV_YIELD_TO_HOLDERS = "Assets Yields To Holders";
const MANAGEMENT_FEES_TO_SUPERSTATE = "Management Fees To Superstate";

async function getPrices(timestamp: number): Promise<number> {
  const api = new sdk.ChainApi({ chain: CHAIN.TEMPO, timestamp });
  await api.getBlock();

  const price = await api.call({
    abi: "uint256:latestAnswer",
    target: APRIME_REDSTONE_ORACLE,
  });
  return price / NAV_DECIMALS;
}

const fetch = async (options: FetchOptions) => {
  const priceYesterday = await getPrices(options.fromTimestamp - 1); // previous window's close, so consecutive windows tile
  const priceToday = await getPrices(options.toTimestamp);

  let totalSupply = await options.api.call({
    abi: "uint256:totalSupply",
    target: APRIME[options.chain],
  });

  totalSupply /= TOKEN_DECIMALS;
  const navYield = totalSupply * (priceToday - priceYesterday);
  const oneYear = 365 * 24 * 60 * 60;
  const timeFrame = options.endTimestamp - options.startTimestamp;
  const managementFee =
    (totalSupply * priceToday * MANAGEMENT_FEE * timeFrame) / oneYear;

  const dailyFees = options.createBalances();
  dailyFees.addUSDValue(navYield, NAV_YIELD);
  dailyFees.addUSDValue(managementFee, MANAGEMENT_FEES);

  const dailyRevenue = options.createBalances();
  dailyRevenue.addUSDValue(managementFee, MANAGEMENT_FEES_TO_SUPERSTATE);

  const dailyProtocolRevenue = options.createBalances();
  dailyProtocolRevenue.addUSDValue(managementFee, MANAGEMENT_FEES_TO_SUPERSTATE);

  const dailySupplySideRevenue = options.createBalances();
  dailySupplySideRevenue.addUSDValue(navYield, NAV_YIELD_TO_HOLDERS);

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue,
    dailySupplySideRevenue,
  };
};

const methodology = {
  Fees: "NAV yield accrued to APRIME holders plus the 0.15% annual management fee.",
  Revenue: "0.15% annual management fee kept by Superstate.",
  ProtocolRevenue: "0.15% annual management fee on APRIME's NAV, kept by Superstate.",
  SupplySideRevenue: "NAV yield accrued to APRIME holders.",
};

const breakdownMethodology = {
  Fees: {
    [NAV_YIELD]: "NAV yield accrued to APRIME token holders.",
    [MANAGEMENT_FEES]: "0.15% annual management fee accrued on APRIME supply.",
  },
  Revenue: {
    [MANAGEMENT_FEES_TO_SUPERSTATE]:
      "0.15% annual management fee kept by Superstate.",
  },
  ProtocolRevenue: {
    [MANAGEMENT_FEES_TO_SUPERSTATE]:
      "0.15% annual management fee on APRIME's NAV, kept by Superstate.",
  },
  SupplySideRevenue: {
    [NAV_YIELD_TO_HOLDERS]: "NAV yield accrued to APRIME token holders.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  methodology,
  breakdownMethodology,
  fetch,
  // APRIME NAV can fall day over day, producing negative daily yield that must be counted instead of rejected.
  allowNegativeValue: true,
  chains: [CHAIN.ETHEREUM, CHAIN.TEMPO],
  // 2026-12-07 is the first window whose open and close oracle reads are official NAVs; the feed printed a non-NAV 10.001268 from 2026-12-03 until late 2026-12-06. ETH first mint is 2026-12-07.
  start: "2026-12-07",
};

export default adapter;
