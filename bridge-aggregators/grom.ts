import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { fetchIntegratorVolumeFromLIFIAPI } from "../helpers/aggregators/lifi";
import { CHAIN } from "../helpers/chains";

// GROM's LI.FI integrator id; same-chain swaps are in aggregators/grom.ts
const INTEGRATORS = ["grom-exchange"];

// EVM source chains offered in GROM's cross-chain swap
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
  CHAIN.LINEA,
  CHAIN.ARC,
  CHAIN.PLASMA,
  CHAIN.XLAYER,
];

const fetch = async (options: FetchOptions) => {
  const dailyBridgeVolume = await fetchIntegratorVolumeFromLIFIAPI(options.chain, options.startTimestamp, options.endTimestamp, INTEGRATORS, "cross-chain");
  return { dailyBridgeVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  doublecounted: true, // GROM transfers are also included in the LI.FI bridge adapter
  fetch,
  chains,
  start: "2026-09-15", // first cross-chain transfer
  methodology: {
    BridgeVolume: "USD value sent in cross-chain transfers made in GROM and routed through LI.FI (integrator grom-exchange), counted on the sending chain. Same-chain swaps and transfers through other routers are excluded.",
  },
};

export default adapter;
