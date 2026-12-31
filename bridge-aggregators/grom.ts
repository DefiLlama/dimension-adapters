import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { fetchIntegratorVolumeFromLIFIAPI } from "../helpers/aggregators/lifi";
import { CHAIN } from "../helpers/chains";

const INTEGRATORS = ["grom-exchange"];

const fetch = async (options: FetchOptions) => {
  const dailyBridgeVolume = await fetchIntegratorVolumeFromLIFIAPI(options.chain, options.startTimestamp, options.endTimestamp, INTEGRATORS, "cross-chain");
  return { dailyBridgeVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  doublecounted: true, // GROM transfers are also included in the LI.FI bridge adapter
  fetch,
  chains: [CHAIN.ETHEREUM, CHAIN.BASE, CHAIN.ARBITRUM, CHAIN.ROBINHOOD, CHAIN.BSC],
  start: "2026-09-15",
  methodology: {
    BridgeVolume: "USD value sent in cross-chain transfers made in GROM and routed through LI.FI (integrator grom-exchange), counted on the sending chain. Refunded transfers, same-chain swaps and transfers through other routers are excluded.",
  },
};

export default adapter;
