import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { fetchIntegratorVolumeFromLIFIAPI } from "../../helpers/aggregators/lifi";
import { CHAIN } from "../../helpers/chains";

const INTEGRATORS = ["nova-p2p"];

// LI.FI's on-chain bridge events no longer carry the integrator name, so volume is read from its analytics API
const fetch = async (options: FetchOptions) => {
  const dailyBridgeVolume = await fetchIntegratorVolumeFromLIFIAPI(options.chain, options.startTimestamp, options.endTimestamp, INTEGRATORS, "cross-chain");
  return { dailyBridgeVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.BSC],
  start: "2026-11-06",
  methodology: {
    BridgeVolume: 'USD value sent in cross-chain transfers NovaP2P Swap routes through LI.FI under its integrator "nova-p2p", counted on the sending chain.',
  },
};

export default adapter;
