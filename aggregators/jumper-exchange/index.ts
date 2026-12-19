import { FetchOptions, FetchResultVolume, SimpleAdapter } from "../../adapters/types";
import { LifiDiamonds, JUMPER_INTEGRATORS, fetchIntegratorVolumeFromLIFIAPI } from "../../helpers/aggregators/lifi";

// Same-chain swaps routed through LI.FI by Jumper's integrator tags, read from the LI.FI analytics API on every chain
// (sending.amountUSD). The API replaces on-chain getLogs, whose public-RPC fallback dropped whole chains.
const fetch: any = async (options: FetchOptions): Promise<FetchResultVolume> => {
  const dailyVolume = await fetchIntegratorVolumeFromLIFIAPI(options.chain, options.startTimestamp, options.endTimestamp, JUMPER_INTEGRATORS, 'same-chain');
  return { dailyVolume } as any;
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  doublecounted: true, // Jumper volume is also included in the LI.FI swap adapter
  adapter: Object.keys(LifiDiamonds).reduce((acc, chain) => {
    return {
      ...acc,
      [chain]: { fetch, start: LifiDiamonds[chain].start, deadFrom: LifiDiamonds[chain].deadFrom, }
    }
  }, {})
};

export default adapter;
