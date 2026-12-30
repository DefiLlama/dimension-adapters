import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import fetchURL from "../utils/fetchURL";

const DAILY_VOLUME_URL = "https://api.v4.parcl.co/v1/stats/daily-volume?range=max";
const MARKETS_URL = "https://validator.v4.parcl.co/v1/markets";
const NOTIONAL_SCALE = 1e14; // price (1e8) * size (1e6)

interface DailyVolumeRow {
  time: number;
  volume: string;
  trades: string;
  openInterest: string | null;
}

interface ValidatorMarket {
  openInterestLong: string;
  oraclePrice: string;
}

const fetch = async (options: FetchOptions) => {
  const rows: DailyVolumeRow[] = await fetchURL(DAILY_VOLUME_URL);
  const entry = rows.find((r) => Number(r.time) === options.startOfDay);

  if (entry && entry.openInterest !== null) {
    // One-sided open interest at UTC day close on the 1e14 scale (size 1e6 * oraclePrice 1e8).
    return {
      openInterestAtEnd: Number(entry.openInterest) / NOTIONAL_SCALE,
    };
  }

  // Fallback for the in-progress current UTC day only if its snapshot is not yet finalized.
  const todayStartOfDay = Math.floor(Date.now() / 86_400_000) * 86_400;
  if (options.startOfDay >= todayStartOfDay) {
    const markets: ValidatorMarket[] = await fetchURL(MARKETS_URL);
    let openInterestAtEnd = 0;
    for (const m of markets) {
      openInterestAtEnd += (Number(m.openInterestLong || 0) * Number(m.oraclePrice || 0)) / NOTIONAL_SCALE;
    }
    return { openInterestAtEnd };
  }

  throw new Error(`No Parcl V4 open interest data for ${options.dateString} (${options.startOfDay})`);
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.OFF_CHAIN],
  start: "2026-09-26",
};

export default adapter;
