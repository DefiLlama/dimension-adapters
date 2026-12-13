import ADDRESSES from "../../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { addAsset, ALGO_ASSET_ID, getAppCalls, ROUTER_V4_APP_ID, routerSwapsIn } from "../../helpers/haystack";

const CORE_ASSETS = new Set([ALGO_ASSET_ID, Number(ADDRESSES.algorand.USDC), Number(ADDRESSES.algorand.USDT)]);

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();

  for await (const root of getAppCalls(ROUTER_V4_APP_ID, options.startTimestamp, options.endTimestamp)) {
    for (const swap of routerSwapsIn(root)) {
      if (!CORE_ASSETS.has(swap.assetIn) && CORE_ASSETS.has(swap.assetOut))
        addAsset(dailyVolume, swap.assetOut, swap.delivered + swap.treasuryFee + swap.referrerFee);
      else
        addAsset(dailyVolume, swap.assetIn, swap.amountIn);
    }
  }

  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ALGORAND],
  // v4 took all router traffic from 2026-11-06; the earlier v3 router logs no swap event
  start: '2026-11-06',
  methodology: {
    Volume: "Value of every swap through the Haystack Router (app 3757715482), from every app and wallet that uses it.",
  },
};

export default adapter;
