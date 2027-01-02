import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { fetchURLAutoHandleRateLimit } from "../../utils/fetchURL";

const API = "https://maxorion.com/api/defillama/volume";

async function fetch(options: FetchOptions) {
  const date = new Date(options.startOfDay * 1000).toISOString().slice(0, 10);
  const { dailyVolumeUSD } = await fetchURLAutoHandleRateLimit(`${API}?date=${date}`);
  if (!Number.isFinite(dailyVolumeUSD)) throw new Error(`No volume for ${date}`);

  const dailyVolume = options.createBalances();
  dailyVolume.addUSDValue(dailyVolumeUSD);
  return { dailyVolume };
}

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.OFF_CHAIN],
  start: "2025-10-29",
  methodology: {
    Volume: "Notional of every trade on all Max Orion perpetual markets in the UTC day, each fill counted once, priced in USDT.",
  },
};

export default adapter;
