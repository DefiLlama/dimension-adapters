import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import fetchURL from "../../utils/fetchURL";

/**
 * SnapPerp Fees & Revenue Adapter (Lighter L2 0% Fee Execution + Non-Custodial SMA)
 */
const API = "https://snapperp.tech/api/defillama/stats";

const fetch = async (options: FetchOptions) => {
  const res = await fetchURL(
    `${API}?start=${options.startTimestamp}&end=${options.endTimestamp}`
  );

  return {
    dailyFees: Number(res?.dailyFeesUsd || 0),
    dailyRevenue: Number(res?.dailyRevenueUsd || 0),
  };
};

const methodology = {
  Fees: "SnapPerp executes non-custodial perpetual orders on Lighter L2 (zkLighter) at 0.00% maker/taker exchange fees. Protocol revenue accrues from optional high-water-mark performance fees on managed non-custodial desks.",
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ZK_LIGHTER],
  start: "2026-12-06",
  methodology,
};

export default adapter;
