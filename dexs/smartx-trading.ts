import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { fetchSmartXVolume, prefetchSmartX, SMARTX_CHAIN_CONFIG } from "../helpers/smartx";

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: false, // Allium's solana.dex.trades lags the chain by 1–2.5 hours.
  doublecounted: true, // The underlying DEXs also report these swaps.
  dependencies: [Dependencies.ALLIUM],
  isExpensiveAdapter: true,
  // The runner attaches each adapter's fetch function to its chain entries.
  adapter: structuredClone(SMARTX_CHAIN_CONFIG),
  prefetch: (options: FetchOptions): Promise<any> => prefetchSmartX("dexs", options),
  fetch: fetchSmartXVolume,
  methodology: {
    Volume: "SmartX counts each spot swap once on the traded asset’s chain, adding back the USDC fee on direct Solana buys and assigning same-chain and cross-chain Relay swaps to their request creation time (createdAt).",
  },
};

export default adapter;
