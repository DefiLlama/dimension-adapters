import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { fetchIntegratorVolumeFromLIFIAPI } from "../../helpers/aggregators/lifi";
import { CHAIN } from "../../helpers/chains";

const INTEGRATORS = ['sharpe.ai'];

// LI.FI's on-chain bridge events no longer carry the integrator name, so volume is read from its analytics API
const fetch = async (options: FetchOptions) => {
  const dailyBridgeVolume = await fetchIntegratorVolumeFromLIFIAPI(options.chain, options.startTimestamp, options.endTimestamp, INTEGRATORS, 'cross-chain');
  return { dailyBridgeVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [
    CHAIN.ARBITRUM, CHAIN.OPTIMISM, CHAIN.BASE, CHAIN.ETHEREUM, CHAIN.AVAX, CHAIN.BSC, CHAIN.LINEA, CHAIN.POLYGON,
    CHAIN.POLYGON_ZKEVM, CHAIN.MODE, CHAIN.SCROLL, CHAIN.ERA, CHAIN.XDAI, CHAIN.BLAST, CHAIN.MANTLE, CHAIN.SEI,
  ],
  start: '2024-04-01',
  methodology: {
    BridgeVolume: 'USD value sent in cross-chain transfers Sharpe routes through LI.FI (integrator "sharpe.ai"), counted on the sending chain.',
  },
};

export default adapter;
