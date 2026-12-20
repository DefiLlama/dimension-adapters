import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { METRIC } from "../../helpers/metrics";
import { chainConfig, getPositionEvents } from "../../dexs/kiloex";

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const events = await getPositionEvents(options);
  // fee has 8 decimals
  const openCloseFees = events.reduce((sum, event) => sum + Number(event.fee) / 1e8, 0);

  dailyFees.addUSDValue(openCloseFees, METRIC.OPEN_CLOSE_FEES);
  dailyRevenue.addUSDValue(openCloseFees * 0.7, "Open/Close Fees To Protocol");
  dailySupplySideRevenue.addUSDValue(openCloseFees * 0.3, "Open/Close Fees To Vault");

  return {
    dailyFees,
    dailyRevenue,
    dailySupplySideRevenue,
    dailyProtocolRevenue: dailyRevenue,
  };
};

const methodology = {
  Fees: "Commissions traders pay when opening and closing KiloEx perpetual positions.",
  Revenue: "70% of opening and closing commissions, kept by the protocol.",
  ProtocolRevenue: "70% of opening and closing commissions, kept by the protocol.",
  SupplySideRevenue: "30% of opening and closing commissions, paid to vault liquidity providers.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.OPEN_CLOSE_FEES]: "Commissions traders pay when opening and closing perpetual positions.",
  },
  Revenue: {
    "Open/Close Fees To Protocol": "70% of opening and closing commissions, kept by the protocol.",
  },
  ProtocolRevenue: {
    "Open/Close Fees To Protocol": "70% of opening and closing commissions, kept by the protocol.",
  },
  SupplySideRevenue: {
    "Open/Close Fees To Vault": "30% of opening and closing commissions, paid to vault liquidity providers.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  methodology,
  breakdownMethodology,
  adapter: chainConfig,
};

export default adapter;
