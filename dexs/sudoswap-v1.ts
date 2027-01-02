import { FetchOptions, Adapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { getTrades } from "../helpers/sudoswap-v1";

const offMarketTransferTxs = new Set([
  "0xe1968bff2963459eb8afa66aec71fb606e972ebf47446ad80baf29903ab68e3a", // Two Lasogette NFTs sold for 51 ETH at a 0.01 ETH floor price
]);

const fetch = async (options: FetchOptions) => {
  const trades = await getTrades(options);
  const dailyVolume = options.createBalances();
  trades
    .filter(
      ({ isSelfTrade, transactionHash }) =>
        !isSelfTrade && !offMarketTransferTxs.has(transactionHash),
    )
    .forEach(({ token, volume }) => dailyVolume.add(token, volume));
  return { dailyVolume };
};

const methodology = {
  Volume:
    "Total value of NFTs traded in Sudoswap v1 pools before seller fees are deducted. Excludes self-trades (a pool's owner trading with their own pool), and off-market transfers.",
};

export default {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ETHEREUM],
  start: "2022-04-28",
  methodology,
} satisfies Adapter;
