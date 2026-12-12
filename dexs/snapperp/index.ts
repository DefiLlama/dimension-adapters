import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import fetchURL from "../../utils/fetchURL";

/**
 * SnapPerp Non-Custodial Perpetual Trading Desk Adapter (Lighter L2 ZK-Rollup)
 * - Tracks ONLY real non-custodial mainnet Lighter L2 perpetual volume executed by live client desks.
 * - Paper/simulation benchmark desks are strictly excluded.
 * - Marked `doublecounted: true` because orders settle on Lighter L2 (`lighterv2`).
 * - Public verifiable API: https://snapperp.tech/api/defillama/stats
 */
const API = "https://snapperp.tech/api/defillama/stats";

const fetch = async (options: FetchOptions) => {
  const res = await fetchURL(
    `${API}?start=${options.startTimestamp}&end=${options.endTimestamp}`
  );
  if (res?.dailyVolumeUsd === undefined) {
    throw new Error(`snapperp: missing dailyVolumeUsd in response ${JSON.stringify(res)}`);
  }

  return {
    dailyVolume: Number(res.dailyVolumeUsd || 0),
  };
};

const methodology = {
  Volume:
    "USD notional of real non-custodial perpetual futures fills executed by SnapPerp live client desks on Lighter L2 (zkLighter). Paper and simulation benchmark desks are strictly excluded.",
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  doublecounted: true,
  fetch,
  chains: [CHAIN.ZK_LIGHTER],
  start: "2026-12-06",
  methodology,
};

export default adapter;
