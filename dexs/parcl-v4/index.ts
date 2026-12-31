import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import fetchURL from "../../utils/fetchURL";

const DAILY_STATS_URL = "https://api.v4.parcl.co/v1/stats/daily-volume?range=max";
const NOTIONAL_SCALE = 1e14; // price (1e8) * size (1e6)

interface DailyStats {
  time: number;
  volume: string;
}

const fetch = async (options: FetchOptions) => {
  const days: DailyStats[] = await fetchURL(DAILY_STATS_URL);
  const day = days.find(({ time }) => time === options.startOfDay);
  if (!day) throw new Error(`No Parcl V4 volume for ${options.dateString}`);

  return { dailyVolume: Number(day.volume) / NOTIONAL_SCALE };
};

const methodology = {
  Volume: "USD notional (price times size) of all perpetual fills on Parcl V4 real estate and crypto markets, each fill counted once.",
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.PARCL],
  start: "2026-09-26",
  methodology,
};

export default adapter;
