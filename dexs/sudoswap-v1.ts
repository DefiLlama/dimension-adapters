import { FetchOptions, Adapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { getTrades } from "../helpers/sudoswap-v1";

const fetch = async (options: FetchOptions) => {
  const trades = await getTrades(options);
  const dailyVolume = options.createBalances();
  trades.forEach(({ token, volume }) => dailyVolume.add(token, volume));
  return { dailyVolume };
};

const methodology = {
  Volume: "Total value of NFTs traded in Sudoswap v1 pools before seller fees are deducted",
};

export default {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ETHEREUM],
  start: "2022-04-28",
  methodology,
} satisfies Adapter;
