import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { fetchIntegratorVolumeFromLIFIAPI } from "../helpers/aggregators/lifi";
import { CHAIN } from "../helpers/chains";

const INTEGRATORS = ["grom-exchange"];

const chains = [
  CHAIN.ETHEREUM,
  CHAIN.OPTIMISM,
  CHAIN.BSC,
  CHAIN.POLYGON,
  CHAIN.ARBITRUM,
  CHAIN.AVAX,
  CHAIN.BASE,
  CHAIN.ROBINHOOD,
  CHAIN.HYPERLIQUID,
  CHAIN.MONAD,
];

// LI.FI's on-chain swap events no longer carry the integrator name, so volume is read from its analytics API
const fetch = async (options: FetchOptions) => {
  const dailyVolume = await fetchIntegratorVolumeFromLIFIAPI(options.chain, options.startTimestamp, options.endTimestamp, INTEGRATORS, "same-chain");
  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  doublecounted: true, // GROM Instant Swap volume is also included in the LI.FI swap adapter
  fetch,
  chains,
  start: "2026-08-22",
  methodology: {
    Volume: "USD value sent in same-chain swaps made through GROM Instant Swap and routed through LI.FI (integrator grom-exchange). Cross-chain transfers and swaps through other GROM routers are excluded.",
  },
};

export default adapter;
