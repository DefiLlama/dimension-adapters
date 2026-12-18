import { FetchOptions, FetchResultVolume, SimpleAdapter } from "../../adapters/types";
import {
  BUNGEE_SWAP_V3_START,
  fetchBungeeChains,
  fetchBungeeData,
  fetchBungeeOpenRouterBridgeVolume,
} from "../../helpers/aggregators/bungee";

// Preserve legacy gateway history through 2026-12-14 and use Bungee's Socket Swap V3 flow from 2026-12-15.
const SWAP_V3_CUTOVER = Math.floor(Date.parse(`${BUNGEE_SWAP_V3_START}T00:00:00Z`) / 1000)

const fetch: any = async (options: FetchOptions): Promise<FetchResultVolume> => {
  const { dailyBridgeVolume } = options.endTimestamp <= SWAP_V3_CUTOVER
    ? await fetchBungeeData(options, { bridgeVolume: true })
    : await fetchBungeeOpenRouterBridgeVolume(options)
  return { 
    dailyBridgeVolume,
  };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  adapter: fetchBungeeChains().reduce((acc, chain) => {
    return {
      ...acc,
      [chain]: {
        fetch,
        start: '2023-08-10',
      }
    }
  }, {})
};

export default adapter;
