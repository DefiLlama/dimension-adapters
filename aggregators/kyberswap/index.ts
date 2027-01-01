import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { httpGet } from "../../utils/fetchURL";

const chainConfig: Record<string, { id: number, start: string, deadFrom?: string }> = {
  [CHAIN.ETHEREUM]: { id: 1, start: '2021-06-01' },
  [CHAIN.ARBITRUM]: { id: 42161, start: '2021-09-22' },
  [CHAIN.AVAX]: { id: 43114, start: '2021-06-01' },
  [CHAIN.BSC]: { id: 56, start: '2021-06-01' },
  // [CHAIN.FANTOM]: {id: 250, start: '2021-06-01'},
  [CHAIN.OPTIMISM]: { id: 10, start: '2021-12-16' },
  [CHAIN.POLYGON]: { id: 137, start: '2021-06-01' },
  [CHAIN.LINEA]: { id: 59144, start: '2023-07-11' },
  // [CHAIN.SCROLL]: {id: 534352, start: '2021-09-22'},
  // [CHAIN.ERA]: {id: 324, start: '2023-03-24'},
  // [CHAIN.CRONOS]: { id: 25, start: '2021-06-01' },
  [CHAIN.BASE]: { id: 8453, start: '2023-08-09' },
  [CHAIN.MANTLE]: { id: 5000, start: '2023-07-17', deadFrom: '2026-02-16' },
  // [CHAIN.BLAST]: {id: 81457, start: '2024-02-29'},
  // [CHAIN.POLYGON_ZKEVM]: { id: 1101, start: '2023-03-27' },
  // [CHAIN.BITTORRENT]: {id: 199, start: '2021-06-01'},
  [CHAIN.SONIC]: { id: 146, start: '2024-12-18' },
  [CHAIN.BERACHAIN]: { id: 80094, start: '2025-02-06' },
  [CHAIN.UNICHAIN]: { id: 130, start: '2025-02-11' },
  [CHAIN.HYPERLIQUID]: { id: 999, start: '2025-07-09' },
  [CHAIN.PLASMA]: { id: 9745, start: '2025-09-24' },
  [CHAIN.ETHERLINK]: { id: 42793, start: '2025-10-02', deadFrom: '2026-02-16' },
  [CHAIN.MONAD]: { id: 143, start: '2025-11-23' },
  [CHAIN.MEGAETH]: { id: 4326, start: '2026-02-09' },
  [CHAIN.ROBINHOOD]: { id: 4663, start: '2026-07-09' },
  [CHAIN.ARC]: { id: 5042, start: '2026-09-14' },
  [CHAIN.ELYSIUM]: { id: 99901, start: '2026-11-04' },
  [CHAIN.RONIN]: { id: 2020, start: '2026-09-23' },
  [CHAIN.INK]: { id: 57073, start: '2026-12-23' }, // volume only, fees/kyberswap-aggregator.ts has no ink yet
};

// Swaps the API counts at a wrong token price; reportedUsd is AmountOutUSD from the router's ClientData event
const mispricedTxs = [
  { chain: CHAIN.BSC, day: '2026-12-28', reportedUsd: 23639632.83, tx: '0x0138fa81c0e767f7a536f836fdf2b279772cd3c8079766072156376f354c5065' }, // USBT -> KP3RB, real value $0.08
];

const fetch = async (options: FetchOptions) => {
  const headers = { origin: "https://common-service.kyberswap.com" };
  const url = `https://common-service.kyberswap.com/api/v1/aggregator/volume/daily?chainId=${chainConfig[options.chain].id}&timestamps=${options.startOfDay}`;
  const reportedVolume = (await httpGet(url, { headers })).data?.volumes?.[0].value;
  const mispricedVolume = mispricedTxs
    .filter(({ chain, day }) => chain === options.chain && day === options.dateString)
    .reduce((sum, { reportedUsd }) => sum + reportedUsd, 0);

  return { dailyVolume: reportedVolume - mispricedVolume };
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  adapter: chainConfig
};

export default adapter;
