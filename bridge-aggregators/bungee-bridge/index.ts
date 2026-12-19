import { FetchOptions, FetchResultVolume, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { fetchBungeeChains, fetchBungeeData } from "../../helpers/aggregators/bungee";

// Legacy gateways stopped bridging on 2026-12-15 and Socket Swap V3 has no OpenRouter on these chains
const CHAINS_WITHOUT_OPEN_ROUTER: string[] = [CHAIN.AURORA, CHAIN.FANTOM, CHAIN.ERA, CHAIN.POLYGON_ZKEVM]

const fetch: any = async (options: FetchOptions): Promise<FetchResultVolume> => {
  const { dailyBridgeVolume } = await fetchBungeeData(options, { bridgeVolume: true, openRouterBridgeVolume: true })
  return { 
    dailyBridgeVolume,
  };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  doublecounted: true, // Bungee's OpenRouter volume is also included in the SOCKET bridge adapter
  adapter: fetchBungeeChains().reduce((acc, chain) => {
    return {
      ...acc,
      [chain]: {
        fetch,
        start: '2023-08-10',
        deadFrom: CHAINS_WITHOUT_OPEN_ROUTER.includes(chain) ? '2026-12-15' : undefined,
      }
    }
  }, {}),
  methodology: {
    BridgeVolume: "Value of tokens sent through Bungee bridge routes: bridge events from Bungee's SocketGateway and BungeeGateway contracts, plus direct bridge and swap-and-bridge calls to Socket's OpenRouter that carry no integrator fee. OpenRouter calls that charge a wallet or integrator fee, or that come through another contract, are excluded.",
  },
};

export default adapter;
