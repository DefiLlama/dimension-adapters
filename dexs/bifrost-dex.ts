import { CHAIN } from "../helpers/chains";
import { FetchOptions } from "../adapters/types";
import fetchURL from "../utils/fetchURL";
let res: any;

const fetch = async (options: FetchOptions) => {
  const date = options.dateString
  if (!res)
    res = fetchURL('https://dapi.bifrost.io/api/dapp/stats/swap')
  const volume: { date: string, amount: number }[] = (await res).volume
  const day = volume.find((v) => v.date === date)

  // The API has no row for days without swaps
  const isNoSwapDay = !day && volume.some((v) => v.date < date) && volume.some((v) => v.date > date)
  if (!day && !isNoSwapDay) throw new Error(`Bifrost DEX: no volume data for ${date}`)

  return { dailyVolume: day?.amount ?? 0 };
};


const adapter: any = {
  fetch,
  chains: [CHAIN.BIFROST],
  start: '2024-11-08',
};

export default adapter;
