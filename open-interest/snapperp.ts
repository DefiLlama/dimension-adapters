import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import fetchURL from "../utils/fetchURL";

/**
 * SnapPerp Open Interest Adapter (Lighter L2 ZK-Rollup)
 * - Tracks date-accurate historical end-of-window and live open perpetual notional
 *   across active non-custodial SnapPerp Lighter L2 client desks.
 * - Paper/simulation benchmark desks are strictly excluded.
 * - Public verifiable API: https://snapperp.tech/api/defillama/stats
 */
const API = "https://snapperp.tech/api/defillama/stats";

const fetch = async (options: FetchOptions) => {
  const res = await fetchURL(
    `${API}?start=${options.startTimestamp}&end=${options.endTimestamp}&date=${options.dateString}`
  );
  if (res?.openInterestUsd === undefined) {
    throw new Error(`snapperp: missing openInterestUsd in response ${JSON.stringify(res)}`);
  }

  return {
    openInterestAtEnd: Number(res.openInterestUsd || 0),
    longOpenInterestAtEnd: Number(res.longOpenInterestUsd || 0),
    shortOpenInterestAtEnd: Number(res.shortOpenInterestUsd || 0),
  };
};

const methodology = {
  OpenInterest:
    "Total USD notional of open perpetual positions at window end across active non-custodial SnapPerp client desks on Lighter L2 (zkLighter). Reconstructed deterministically for historical dates and reconciled live for the current window. Paper desks are strictly excluded.",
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
