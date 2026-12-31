import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import fetchURL from "../utils/fetchURL";

const DAILY_STATS_URL = "https://api.v4.parcl.co/v1/stats/daily-volume?range=max";
const NOTIONAL_SCALE = 1e14; // oracle price (1e8) * size (1e6)

interface DailyStats {
  time: number;
  openInterest: string | null;
}

const fetch = async (options: FetchOptions) => {
  const days: DailyStats[] = await fetchURL(DAILY_STATS_URL);
  const day = days.find(({ time }) => time === options.startOfDay);
  if (!day?.openInterest) throw new Error(`No Parcl V4 open interest for ${options.dateString}`);

  return { openInterestAtEnd: Number(day.openInterest) / NOTIONAL_SCALE };
};

const methodology = {
  OpenInterest: "USD open interest across all Parcl V4 perpetual markets at the end of the UTC day, valued at the oracle price and counting each matched long and short once.",
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.PARCL],
  start: "2026-09-26",
  methodology,
};

export default adapter;
