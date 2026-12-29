import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

const poolCreatedEvent = "event PoolCreated(address pool)";
const buyEvent = "event Buy(address indexed caller, uint256 assets, uint256 shares, uint256 swapFee)";
const sellEvent = "event Sell(address indexed caller, uint256 shares, uint256 assets, uint256 swapFee)";

type Factory = { target: string; fromBlock: number };

const chainConfig: Record<string, { start: string; factories: Factory[] }> = {
  [CHAIN.ETHEREUM]: {
    start: "2023-12-18",
    factories: [
      { target: "0x0516a838c4c3225bd57ffc40768a634f6adf4e4b", fromBlock: 18803158 },
      { target: "0x53e6dd5164a07f98d296f05c5e139c2a5651a7b8", fromBlock: 20311381 },
    ],
  },
  [CHAIN.POLYGON]: {
    start: "2023-12-18",
    factories: [
      { target: "0x880f17fb7b1d5aafaf36d0ac9d5a81f5c543d71d", fromBlock: 51154748 },
      { target: "0x23f651904a3fc96d926bdcec94025a23f3347cc3", fromBlock: 59797794 },
    ],
  },
  [CHAIN.ARBITRUM]: {
    start: "2023-12-18",
    factories: [
      { target: "0x880f17fb7b1d5aafaf36d0ac9d5a81f5c543d71d", fromBlock: 160823202 },
      { target: "0x53e6dd5164a07f98d296f05c5e139c2a5651a7b8", fromBlock: 233028598 },
    ],
  },
  [CHAIN.AVAX]: {
    start: "2023-12-18",
    factories: [{ target: "0xa5033a6bdb31e52ce6ba9c67bff7331ac2686e72", fromBlock: 39152074 }],
  },
  [CHAIN.BASE]: {
    start: "2024-01-06",
    factories: [
      { target: "0x880f17fb7b1d5aafaf36d0ac9d5a81f5c543d71d", fromBlock: 8866641 },
      { target: "0x53e6dd5164a07f98d296f05c5e139c2a5651a7b8", fromBlock: 17199788 },
    ],
  },
  [CHAIN.BSC]: {
    start: "2024-07-25",
    factories: [{ target: "0x53e6dd5164a07f98d296f05c5e139c2a5651a7b8", fromBlock: 40786189 }],
  },
  // chain halted, no working public RPC
  // [CHAIN.BLAST]: {
  //   start: "2023-12-18",
  //   factories: [{ target: "0x53e6dd5164a07f98d296f05c5e139c2a5651a7b8", fromBlock: 6557829 }],
  // },
};

const fetch = async ({ chain, api, getLogs, createBalances, startTimestamp }: FetchOptions) => {
  const dailyVolume = createBalances();

  const poolLogs = await Promise.all(chainConfig[chain].factories.map((factory) =>
    getLogs({ ...factory, eventAbi: poolCreatedEvent, cacheInCloud: true })
  ));
  const pools = poolLogs.flat().map((log: any) => log.pool);
  const saleEnds = await api.multiCall({ abi: "uint256:saleEnd", calls: pools });
  const openPools = pools.filter((_, i) => Number(saleEnds[i]) > startTimestamp);
  if (!openPools.length) return { dailyVolume };

  const [assets, buys, sells] = await Promise.all([
    api.multiCall({ abi: "address:asset", calls: openPools }),
    getLogs({ targets: openPools, eventAbi: buyEvent, flatten: false }),
    getLogs({ targets: openPools, eventAbi: sellEvent, flatten: false }),
  ]);

  openPools.forEach((_, i) => {
    [...buys[i], ...sells[i]].forEach((swap: any) => dailyVolume.add(assets[i], swap.assets));
  });

  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
};

export default adapter;
