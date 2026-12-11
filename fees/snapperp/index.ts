import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import fetchURL from "../../utils/fetchURL";

/**
 * SnapPerp Fees & Revenue Adapter (Lighter L2 0% Exchange Fee Execution + Non-Custodial Managed Desks)
 */
const API = "https://snapperp.tech/api/defillama/stats";

const fetch = async (options: FetchOptions) => {
  const res = await fetchURL(
    `${API}?start=${options.startTimestamp}&end=${options.endTimestamp}`
  );
  if (res?.dailyFeesUsd === undefined || res?.dailyRevenueUsd === undefined) {
    throw new Error(`snapperp: missing fee metrics in response ${JSON.stringify(res)}`);
  }

  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();

  const perfRevUsd = Number(res.dailyRevenueUsd || 0);
  const grossFeesUsd = Math.max(Number(res.dailyFeesUsd || 0), perfRevUsd);

  dailyFees.addUSDValue(grossFeesUsd, "Performance Fees");
  dailyRevenue.addUSDValue(perfRevUsd, "Performance Fees");

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
  };
};

const methodology = {
  Fees: "Gross fees collected by SnapPerp across non-custodial Lighter L2 desks, consisting of 0.00% underlying Lighter L2 maker/taker exchange fees plus optional high-water-mark performance fees charged on realized net desk profits.",
  Revenue: "100% of high-water-mark performance fees retained by SnapPerp on managed non-custodial desks.",
  ProtocolRevenue: "All SnapPerp performance fee revenue accrues directly to the SnapPerp protocol treasury.",
};

const breakdownMethodology = {
  Fees: {
    "Performance Fees": "High-water-mark performance fees collected on realized profits from managed non-custodial Lighter L2 desks (underlying Lighter L2 execution fees are 0.00%).",
  },
  Revenue: {
    "Performance Fees": "Protocol-retained high-water-mark performance fees from managed non-custodial Lighter L2 desks.",
  },
  ProtocolRevenue: {
    "Performance Fees": "Protocol treasury share of SnapPerp managed-desk performance fees.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ZK_LIGHTER],
  start: "2026-12-06",
  methodology,
  breakdownMethodology,
};

export default adapter;
