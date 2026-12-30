import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import fetchURL from "../../utils/fetchURL";

const DAILY_VOLUME_URL = "https://api.v4.parcl.co/v1/stats/daily-volume?range=max";
const NOTIONAL_SCALE = 1e14; // price (1e8) * size (1e6)

interface DailyVolumeRow {
  time: number;
  volume: string;
  trades: string;
  openInterest: string | null;
  accounts: string | null;
}

const fetch = async (options: FetchOptions) => {
  const rows: DailyVolumeRow[] = await fetchURL(DAILY_VOLUME_URL);
  const entry = rows.find((r) => Number(r.time) === options.startOfDay);
  if (!entry) {
    throw new Error(`No Parcl V4 daily volume data for ${options.dateString} (${options.startOfDay})`);
  }

  // Indexer counts each fill once at price (1e8) * size (1e6) precision.
  const dailyVolume = Number(entry.volume) / NOTIONAL_SCALE;

  return {
    dailyVolume,
  };
};

const methodology = {
  Volume:
    "Daily perpetual futures trading volume across all Parcl V4 real estate index and crypto markets, counted once per fill from Parcl V4's public daily-volume rollup API.",
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  // Orders are matched and positions are held on Parcl Chain; Solana settles
  // bridge deposits and withdrawals.
  chains: [CHAIN.OFF_CHAIN],
  start: "2026-09-26",
  methodology,
};

export default adapter;
