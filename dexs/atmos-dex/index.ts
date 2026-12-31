import { PromisePool } from "@supercharge/promise-pool";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { fetchURLAutoHandleRateLimit } from "../../utils/fetchURL";
import { sleep } from "../../utils/utils";

// Volume is only available per pool, in 12h buckets
const API_ENDPOINT = "https://api.atmos.ag/stats/api";
const POOLS_PAGE_SIZE = 1000;
// The API allows 120 requests per window per IP
const POOL_REQUEST_CONCURRENCY = 2;
const POOL_REQUEST_DELAY_MS = 800;
// Attempts are 5s apart, enough to outlast a one-minute rate limit
const MAX_ATTEMPTS = 13;

const invalidSpikes = [
  "2026-07-27", // solido protocol exploit
]

interface AtmosPool {
  poolAddress: string;
  volume: number;
  createdAt?: string;
}

interface AtmosPoolStatsRow {
  startTime: string;
  totalVolume: string | number;
}

const getAllPools = async (period: "7d" | "30d"): Promise<AtmosPool[]> => {
  const pools: AtmosPool[] = [];
  let total = Infinity;
  while (pools.length < total) {
    const { data } = await fetchURLAutoHandleRateLimit(
      `${API_ENDPOINT}/pools?limit=${POOLS_PAGE_SIZE}&offset=${pools.length}&period=${period}`,
      MAX_ATTEMPTS
    );
    if (!data?.pools?.length) throw new Error(`Atmos API returned no pools at offset ${pools.length}`);
    pools.push(...data.pools);
    total = data.total;
  }
  return pools;
}

const fetch = async (options: FetchOptions) => {
  if (invalidSpikes.includes(options.dateString)) {
    return {
      dailyVolume: 0,
    };
  }

  const startMs = options.startOfDay * 1000;
  const endMs = (options.startOfDay + 86400) * 1000;
  const startTime = new Date(startMs).toISOString();
  const endTime = new Date(endMs).toISOString();
  const age = Math.floor(Date.now() / 1000) - options.startOfDay - 86400;
  const period = age <= 6 * 86400 ? "7d" : "30d";
  const filterByPeriodVolume = age <= 29 * 86400;

  const pools = await getAllPools(period);
  const candidatePools = pools.filter((pool) => {
    if (pool.createdAt && new Date(pool.createdAt).getTime() >= endMs) return false;
    if (filterByPeriodVolume && Number(pool.volume) <= 0) return false;
    return true;
  });

  const { results } = await PromisePool
    .withConcurrency(POOL_REQUEST_CONCURRENCY)
    .for(candidatePools)
    .handleError((error) => { throw error; })
    .process(async ({ poolAddress }) => {
      await sleep(POOL_REQUEST_DELAY_MS);
      const { data } = await fetchURLAutoHandleRateLimit(
        `${API_ENDPOINT}/pools/${poolAddress}/stats?startTime=${startTime}&endTime=${endTime}`,
        MAX_ATTEMPTS
      );
      const dayRows = ((data?.stats ?? []) as AtmosPoolStatsRow[]).filter((row) => {
        const rowMs = Date.parse(row.startTime);
        return rowMs >= startMs && rowMs < endMs;
      });
      // Idle pools still get rows with 0 volume, so no rows means missing data
      if (!dayRows.length) throw new Error(`Atmos API has no ${options.dateString} data for pool ${poolAddress}`);
      return dayRows.reduce((sum, row) => sum + Number(row.totalVolume), 0);
    });

  const dailyVolume = results.reduce((sum, value) => sum + value, 0);
  return {
    dailyVolume: Math.round(dailyVolume),
  };
};

const methodology = {
  Volume: "Swap volume across all Atmos DEX pools.",
};

const adapter: SimpleAdapter = {
  methodology,
  adapter: {
    [CHAIN.SUPRA]: {
      fetch,
      start: "2025-09-23",
    },
  },
};

export default adapter;
