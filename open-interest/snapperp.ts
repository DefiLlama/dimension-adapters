import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import fetchURL from "../utils/fetchURL";

const API = "https://snapperp.tech/api/defillama/stats";

const fetch = async (options: FetchOptions) => {
  const res = await fetchURL(`${API}?end=${options.endTimestamp}`);
  if (res?.openInterestUsd === undefined) {
    throw new Error(`snapperp: missing openInterestUsd in response ${JSON.stringify(res)}`);
  }

  return {
    openInterestAtEnd: Number(res.openInterestUsd),
    longOpenInterestAtEnd: Number(res.longOpenInterestUsd),
    shortOpenInterestAtEnd: Number(res.shortOpenInterestUsd),
  };
};

const methodology = {
  OpenInterest:
    "Total USD notional of open perpetual positions at the end of the day across SnapPerp client desks on Lighter L2 (zkLighter). Paper desks are excluded.",
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: false, // open interest is a snapshot at the window end, hourly pulls would sum it
  doublecounted: true, // positions live on Lighter, whose open interest is already tracked
  fetch,
  chains: [CHAIN.ZK_LIGHTER],
  start: "2026-12-06",
  methodology,
};

export default adapter;
