import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { getConfig } from "../../helpers/cache";
import { basisTradingPoolIds, fees, feesConfig } from "../solv-finance";

const fetch = async (options: FetchOptions) => {
  const contracts = await getConfig('solv-fi/fees', feesConfig);
  const pools = contracts[CHAIN.BSC].filter((pool: any) => basisTradingPoolIds.has(pool.poolId.toLowerCase()));
  if (pools.length !== basisTradingPoolIds.size)
    throw new Error("solv-basis-trading: a fund is missing from Solv's fee config");

  const { dailyFees, dailyRevenue, dailySupplySideRevenue } = await fees(options, pools, METRIC.ASSETS_YIELDS);

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
    dailySupplySideRevenue,
  };
};

const methodology = {
  Fees: "Yield earned by the SolvBTC Trading Strategy Vault and SolvBTC.JUP funds on BSC, before Solv's share.",
  Revenue: "Solv's share of the yield earned by the SolvBTC Trading Strategy Vault and SolvBTC.JUP funds.",
  ProtocolRevenue: "Solv's share of the yield earned by the SolvBTC Trading Strategy Vault and SolvBTC.JUP funds, kept by Solv.",
  SupplySideRevenue: "Yield earned by the SolvBTC Trading Strategy Vault and SolvBTC.JUP funds that stays with their depositors.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.ASSETS_YIELDS]: "Yield earned by the funds, before Solv's share.",
  },
  Revenue: {
    [METRIC.ASSETS_YIELDS]: "Solv's share of the funds' yield.",
  },
  ProtocolRevenue: {
    [METRIC.ASSETS_YIELDS]: "Solv's share of the funds' yield.",
  },
  SupplySideRevenue: {
    [METRIC.ASSETS_YIELDS]: "Yield that stays with the funds' depositors.",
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
    [CHAIN.BSC]: { fetch, start: "2024-05-30" }, // SolvBTC Trading Strategy Vault created
  },
};

export default adapter;
