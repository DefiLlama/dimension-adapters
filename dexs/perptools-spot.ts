import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { ATLAS_START, fetchAtlasSpot } from "../fees/perptools";

// Spot builder fees are counted in fees/perptools.ts.
const fetch = async (options: FetchOptions) => {
  const spot = await fetchAtlasSpot(options);
  return { dailyVolume: spot.takerVolume };
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.LAYERZERO_ZERO],
  start: ATLAS_START,
  doublecounted: true,
  methodology: {
    Volume: "Taker volume of spot fills carrying the PERPTools Builder ID on the LayerZero ATLAS order book.",
  },
};

export default adapter;
