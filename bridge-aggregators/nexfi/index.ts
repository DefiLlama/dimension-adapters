import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { LifiDiamonds, fetchIntegratorVolumeFromLIFIAPI } from "../../helpers/aggregators/lifi";

// Relay bridges are not counted: NexFi sends them without a referrer or app fee, so nothing names NexFi
const INTEGRATORS = ['swap-and-bridge']
const START = '2026-10-18' // first NexFi transfer on LI.FI

// LI.FI's on-chain bridge events no longer carry the integrator name, so volume is read from its analytics API
const fetch = async (options: FetchOptions) => {
  const dailyBridgeVolume = await fetchIntegratorVolumeFromLIFIAPI(options.chain, options.startTimestamp, options.endTimestamp, INTEGRATORS, 'cross-chain');
  return { dailyBridgeVolume };
};

const later = (a: string, b: string) => (a > b ? a : b);

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  doublecounted: true, // NexFi volume is also included in the LI.FI bridge adapter
  adapter: Object.keys(LifiDiamonds).reduce((acc, chain) => {
    return {
      ...acc,
      [chain]: { fetch, start: later(LifiDiamonds[chain].start, START), deadFrom: LifiDiamonds[chain].deadFrom, }
    }
  }, {}),
  methodology: {
    BridgeVolume: 'Value sent from each chain in cross-chain transfers made on NexFi and routed through LI.FI (integrator id "swap-and-bridge"). Relay bridges are excluded because they carry no NexFi identifier.',
  },
};

export default adapter;
