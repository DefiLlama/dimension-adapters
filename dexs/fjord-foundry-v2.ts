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

const fetch = async ({ chain, api, getLogs, createBalances }: FetchOptions) => {
  const dailyVolume = createBalances();

  const poolLogs = await Promise.all(chainConfig[chain].factories.map((factory) =>
    getLogs({ ...factory, eventAbi: poolCreatedEvent, cacheInCloud: true })
  ));
  const poolSet = new Set<string>(poolLogs.flat().map((log: any) => String(log.pool).toLowerCase()));
  if (!poolSet.size) return { dailyVolume };

  const [rawBuys, rawSells] = await Promise.all([
    // allowParseFailure: other contracts' Buy/Sell logs with a different layout must not fail the scan
    getLogs({ noTarget: true, eventAbi: buyEvent, onlyArgs: false, allowParseFailure: true }),
    getLogs({ noTarget: true, eventAbi: sellEvent, onlyArgs: false, allowParseFailure: true }),
  ]);

  const swaps = [...rawBuys, ...rawSells].filter((log: any) => poolSet.has(String(log.address).toLowerCase()));
  if (!swaps.length) return { dailyVolume };

  const activePools = Array.from(new Set<string>(swaps.map((log: any) => String(log.address).toLowerCase())));
  const assets = await api.multiCall({ abi: "address:asset", calls: activePools, permitFailure: true });
  const assetByPool = new Map<string, string>(activePools.map((pool, i) => [pool, assets[i]]));

  for (const log of swaps) {
    const asset = assetByPool.get(String(log.address).toLowerCase());
    if (asset) dailyVolume.add(asset, log.args.assets);
  }

  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
};

export default adapter;
