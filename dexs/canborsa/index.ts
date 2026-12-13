import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import fetchURL from "../../utils/fetchURL";

// Orders are matched off-ledger; collateral sits with the custody party on Canton:
// canborsa-vault-1::122056522877d74ffc2938195dfea95c1bea9bd9174968a81294591429d6a5cdc49d
// API docs: https://app.canborsa.com/api-docs
const API = "https://app.canborsa.com/api/open/v1/perpetuals";

const toIso = (timestamp: number) => new Date(timestamp * 1000).toISOString();

const fetch = async (options: FetchOptions) => {
  const res = await fetchURL(`${API}/volume?start=${toIso(options.startTimestamp)}&end=${toIso(options.endTimestamp)}`);
  if (res?.volumeUsd === undefined) throw new Error(`canborsa: no volume in response ${JSON.stringify(res)}`);

  return { dailyVolume: Number(res.volumeUsd) };
};

const methodology = {
  Volume:
    "USD notional of every perpetual trade: the position size at each open, increase, partial and full close, at the fill price. Each fill is one trade between the user and the venue, counted once. Liquidations are excluded.",
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.OFF_CHAIN],
  start: "2026-06-11",
  methodology,
};

export default adapter;
