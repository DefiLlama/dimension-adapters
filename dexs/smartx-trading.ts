import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { getSmartxBalances, prefetchSmartx, smartxChains } from "../helpers/smartx";

const fetch = async (options: FetchOptions) => ({ dailyVolume: getSmartxBalances(options, "volume") });

const adapter: SimpleAdapter = {
  version: 1, // Allium indexes Solana with a lag that fails most hourly runs, and the round-trip filter needs the full day
  fetch,
  prefetch: prefetchSmartx,
  adapter: smartxChains,
  dependencies: [Dependencies.ALLIUM],
  doublecounted: true, // the DEXs that fill the swaps report them too
  methodology: {
    Volume: "USDC value of spot trades made in the SmartX app: swaps on Solana, and trades of tokens on other chains, which are paid from or to USDC on Solana and counted on the token's chain. Excludes Solana wallets that only trade back and forth without taking a position, and prediction-market trades, which are listed separately.",
  },
};

export default adapter;
