import fetchURL from "../../utils/fetchURL";
import { FetchOptions, FetchResult, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";

const chainConfig: Record<string, { id: number, start: string }> = {
  [CHAIN.BASE]: { id: 8453, start: '2025-04-04' },
  [CHAIN.HYPERLIQUID]: { id: 999, start: '2025-09-08' },
  [CHAIN.STARKNET]: { id: 23448594291968336, start: '2024-03-02' },
  [CHAIN.MONAD]: { id: 143, start: '2025-11-26' },
  [CHAIN.BSC]: { id: 56, start: '2026-08-26' },
  [CHAIN.ETHEREUM]: { id: 1, start: '2026-12-10' },
  [CHAIN.ROBINHOOD]: { id: 4663, start: '2026-12-03' },
};

const URL = "https://graph.fibrous.finance/volume/daily";

interface IAPIResponse {
  status: number;
  data: {
    dailyVolume: string;
    startTimestamp: number;
    endTimestamp: number;
  };
  message: string;
}

const fetch = async (options: FetchOptions): Promise<FetchResult> => {
  const { startTimestamp, endTimestamp } = options;
  const { data }: IAPIResponse = await fetchURL(
    `${URL}?chainId=${chainConfig[options.chain].id}&startTimestamp=${startTimestamp}&endTimestamp=${endTimestamp}`
  );
  if (data?.startTimestamp !== startTimestamp || data?.endTimestamp !== endTimestamp || data.dailyVolume == null)
    throw new Error(`fibrous-finance: no volume for ${options.chain} ${startTimestamp}-${endTimestamp}`);

  return { dailyVolume: Number(data.dailyVolume) };
};

const methodology = {
  Volume: "USD volume of swaps routed through the Fibrous router and of orders settled by the Fibrous CoW Protocol solver, each trade counted once; staging (barn) trades are excluded.",
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  doublecounted: true, // Fibrous solver fills CoW Protocol orders, and aggregators/cowswap counts the same trades
  adapter: chainConfig,
  fetch,
  methodology,
};

export default adapter;
