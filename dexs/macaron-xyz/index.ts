import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { getUniV2LogAdapter } from "../../helpers/uniswap";

// https://github.com/DefiLlama/DefiLlama-Adapters/blob/main/projects/macaron-xyz/index.js
const factories = [
  "0x05daB9D11A0e14E68862cd08A73A7362Bb93a331",
  "0x1037E9078df7ab09B9AF78B15D5E7aaD7C1AfDd0",
];

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();

  for (const factory of factories) {
    const { dailyVolume: factoryVolume } = await getUniV2LogAdapter({ factory, noStablePairs: true })(options);
    dailyVolume.add(factoryVolume);
  }

  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.BITLAYER],
  start: "2024-05-15",
  methodology: {
    Volume: "Swap volume on Macaron pairs on Bitlayer, from the Swap events of pairs created by the two Macaron factories.",
  },
};

export default adapter;
