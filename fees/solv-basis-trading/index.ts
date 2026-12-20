import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { getConfig } from "../../helpers/cache";
import { basisTradingPoolIds, fees, feesConfig } from "../solv-finance";

const fetch = async (options: FetchOptions) => {
  const contracts = await getConfig('solv-fi/fees', feesConfig);
  const pools = (contracts.bsc ?? []).filter((pool: any) => basisTradingPoolIds.has(pool.poolId.toLowerCase()));
  if (pools.length !== basisTradingPoolIds.size)
    throw new Error(`solv-basis-trading: ${basisTradingPoolIds.size - pools.length} fund(s) missing from Solv's fee config`);

  const { dailyFees, dailyRevenue, dailySupplySideRevenue } = await fees(options, pools, METRIC.ASSETS_YIELDS);

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  };
};

const methodology = {
  Fees: "Yield of the SolvBTC Trading Strategy Vault and SolvBTC.JUP funds: NAV growth times fund shares, grossed up by Solv's share set in Solv's fee config.",
  Revenue: "Solv's share of the yield, as set in Solv's fee config.",
  ProtocolRevenue: "Solv's share of the yield, as set in Solv's fee config.",
  SupplySideRevenue: "Yield left to the funds' depositors.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.ASSETS_YIELDS]: "NAV growth of the funds times their shares, before Solv's share.",
  },
  Revenue: {
    [METRIC.ASSETS_YIELDS]: "Solv's share of the funds' yield.",
  },
  ProtocolRevenue: {
    [METRIC.ASSETS_YIELDS]: "Solv's share of the funds' yield.",
  },
  SupplySideRevenue: {
    [METRIC.ASSETS_YIELDS]: "Yield left to the funds' depositors.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  // NAV can be marked down, as in fees/solv-finance
  allowNegativeValue: true,
  methodology,
  breakdownMethodology,
  adapter: {
    // first day all BSC funds in Solv's fee config exist; fees/solv-finance BSC cannot run before it
    [CHAIN.BSC]: { fetch, start: "2025-04-25" },
  },
};

export default adapter;
