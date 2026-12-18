import type { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { httpGet } from "../../utils/fetchURL";

// Program ID : https://solscan.io/account/DRVSpZ2YUYYKgZP8XtLhAGtT1zYSCKzeHfb4DgRnrgqD
const API_URL = "https://vol.mainnet.deriverse.io/volumes";
const MARKET = "spot";
const HOUR_SECONDS = 60 * 60;
const DAY_SECONDS = 24 * HOUR_SECONDS;
const HOURLY_START_TIMESTAMP = 1779321600; // 2026-05-21T00:00:00.000Z

interface VolumeResponse {
  period?: string;
  market?: string;
  date?: string | null;
  windowStart?: string;
  windowEnd?: string;
  totals?: {
    usd?: number | null;
  };
  coverage?: {
    totalRows?: number;
    rawOnlyRows?: number;
    usdComplete?: boolean;
  };
}

const getDailyVolume = (response: VolumeResponse, context: string) => {
  if (response.coverage && response.coverage.usdComplete === false) {
    throw new Error(`Deriverse volume API has ${response.coverage.rawOnlyRows ?? "some"} rows without USD coverage`);
  }

  const dailyVolume = response.totals?.usd;
  if (dailyVolume === null || dailyVolume === undefined) {
    if (response.coverage?.totalRows === 0) return 0;
    throw new Error(`Deriverse volume API did not return USD volume for ${context}`);
  }

  if (!Number.isFinite(dailyVolume)) {
    throw new Error(`Invalid Deriverse daily volume for ${context}`);
  }

  return dailyVolume;
};

const fetchRangeVolume = async (bucketStartTimestamp: number, bucketEndTimestamp: number) => {
  const response: VolumeResponse = await httpGet(
    `${API_URL}?period=range&startTimestamp=${bucketStartTimestamp}&endTimestamp=${bucketEndTimestamp}&market=${MARKET}`
  );

  if (response.period !== "range" || response.market !== MARKET) {
    throw new Error(`Unexpected Deriverse volume API response for ${bucketStartTimestamp}-${bucketEndTimestamp}`);
  }

  const expectedWindowStart = new Date(bucketStartTimestamp * 1000).toISOString();
  const expectedWindowEnd = new Date(bucketEndTimestamp * 1000).toISOString();
  if (response.windowStart !== expectedWindowStart || response.windowEnd !== expectedWindowEnd) {
    throw new Error(
      `Deriverse volume API returned window ${response.windowStart}-${response.windowEnd}, expected ${expectedWindowStart}-${expectedWindowEnd}`
    );
  }

  return { dailyVolume: getDailyVolume(response, `${bucketStartTimestamp}-${bucketEndTimestamp}`) };
};

const fetchDailyBackfillVolume = async (options: FetchOptions) => {
  const response: VolumeResponse = await httpGet(`${API_URL}?period=day&date=${options.dateString}&market=${MARKET}`);
  const expectedWindowEnd = new Date((Date.parse(`${options.dateString}T00:00:00.000Z`) / 1000 + DAY_SECONDS) * 1000)
    .toISOString()
    .slice(0, 10);

  if (
    response.period !== "day" ||
    response.market !== MARKET ||
    response.date !== options.dateString ||
    response.windowStart !== options.dateString ||
    response.windowEnd !== expectedWindowEnd
  ) {
    throw new Error(`Unexpected Deriverse daily volume API response for ${options.dateString}`);
  }

  return { dailyVolume: getDailyVolume(response, options.dateString) };
};

const fetch = async (options: FetchOptions) => {
  // Hourly slices end at HH:59:59 or HH+1:00:00, and the API only counts one-minute buckets that lie wholly inside
  // the range, so a request ending HH:59:59 leaves out minute HH:59: ask for whole UTC hours instead.
  const bucketStartTimestamp = Math.ceil(options.startTimestamp / HOUR_SECONDS) * HOUR_SECONDS;
  const bucketEndTimestamp = Math.ceil(options.endTimestamp / HOUR_SECONDS) * HOUR_SECONDS;

  if (bucketStartTimestamp >= HOURLY_START_TIMESTAMP) {
    return fetchRangeVolume(bucketStartTimestamp, bucketEndTimestamp);
  }

  // Before HOURLY_START_TIMESTAMP the API has day totals only: book the day in its 00:00 slice
  if (bucketStartTimestamp % DAY_SECONDS !== 0) {
    return { dailyVolume: 0 };
  }

  return fetchDailyBackfillVolume(options);
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.SOLANA],
  start: "2026-04-26",
  methodology: {
  Volume: "Volume of all swaps on the Deriverse platform.",
  },
};

export default adapter;
