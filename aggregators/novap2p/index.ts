import ADDRESSES from "../../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { fetchTransfersFromLIFIAPI } from "../../helpers/aggregators/lifi";
import { CHAIN } from "../../helpers/chains";

const INTEGRATOR = "nova-p2p";

const chainConfig: Record<string, { start: string; wrappedNative: string }> = {
  [CHAIN.BSC]: { start: "2026-11-06", wrappedNative: ADDRESSES.bsc.WBNB },
  [CHAIN.ARBITRUM]: { start: "2026-11-27", wrappedNative: ADDRESSES.arbitrum.WETH },
};

// LI.FI's on-chain swap events no longer carry the integrator name, so swaps are read from its analytics API
const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const nativeTokens = [ADDRESSES.null, chainConfig[options.chain].wrappedNative.toLowerCase()];
  const isNative = (token?: { address: string }) => nativeTokens.includes(String(token?.address).toLowerCase());
  const transfers = await fetchTransfersFromLIFIAPI(options.startTimestamp, options.endTimestamp, [INTEGRATOR], options.chain);

  for (const { sending, receiving, substatus } of transfers) {
    // a refunded bridge reports its source chain as receiving chain
    if (receiving.chainId !== sending.chainId || substatus === "REFUNDED") continue;
    const isWrapOrUnwrap = isNative(sending.token) && isNative(receiving.token);
    if (!isWrapOrUnwrap) dailyVolume.addUSDValue(Number(sending.amountUSD));
  }

  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  methodology: {
    Volume: 'USD value sent in same-chain swaps NovaP2P Swap routes through LI.FI under its integrator "nova-p2p". Wrapping or unwrapping the native coin is not counted.',
  },
};

export default adapter;
