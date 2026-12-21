import { PromisePool } from "@supercharge/promise-pool";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { httpGet } from "../../utils/fetchURL";
import { sleep } from "../../utils/utils";

// Atmos removed the aggregate /stats/defillama/stats route. The replacement stats API returns
// 12h per-pool buckets; summing them for the UTC day reproduces the old daily Dex volume.
const API_ENDPOINT = "https://api.atmos.ag/stats/api";
const POOLS_PAGE_SIZE = 1000;
const POOL_REQUEST_CONCURRENCY = 2;
const POOL_REQUEST_DELAY_MS = 800;
const RATE_LIMIT_WAIT_MS = 60_000;
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_RETRIES = 5;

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

interface AtmosResponse<T> {
  success?: boolean;
  data?: T;
  error?: string;
  message?: string;
}

function isRateLimited(error: any) {
  const reason = String(error?.axiosError ?? error?.message ?? error);
  return reason.includes("ip_rate_limited") || reason.includes("status code 429");
}

async function requestAtmos<T>(url: string): Promise<AtmosResponse<T>> {
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      const response = await httpGet(url, { timeout: REQUEST_TIMEOUT_MS }) as AtmosResponse<T>;
      if (response?.error === "ip_rate_limited") {
        if (attempt === MAX_RETRIES) throw new Error(`Atmos API rate limited: ${url}`);
        await sleep(RATE_LIMIT_WAIT_MS);
        continue;
      }
      if (response?.success === false) {
        throw new Error(`Atmos API error: ${response.message ?? response.error ?? "unknown error"} (${url})`);
      }
      return response;
    } catch (error: any) {
      if (attempt === MAX_RETRIES) throw error;
      if (isRateLimited(error)) {
        await sleep(RATE_LIMIT_WAIT_MS);
        continue;
      }
      const message = String(error?.axiosError ?? error?.message ?? error);
      if (attempt === 0 && /status code 5\d\d|timeout|ECONN|ETIMEDOUT|socket hang up|ENOTFOUND|EAI_AGAIN/.test(message)) {
        await sleep(5_000);
        continue;
      }
      throw error;
    }
  }
  throw new Error(`Atmos API request failed: ${url}`);
}

async function getAllPools(period: "7d" | "30d"): Promise<AtmosPool[]> {
  const pools: AtmosPool[] = [];
  let offset = 0;
  while (true) {
    const response = await requestAtmos<{ pools: AtmosPool[]; total?: number }>(
      `${API_ENDPOINT}/pools?limit=${POOLS_PAGE_SIZE}&offset=${offset}&period=${period}`
    );
    const page = response.data?.pools ?? [];
    pools.push(...page);
    const total = Number(response.data?.total);
    if (!page.length || (Number.isFinite(total) && pools.length >= total) || page.length < POOLS_PAGE_SIZE) break;
    offset += page.length;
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
    if (!pool.poolAddress) return false;
    if (pool.createdAt && new Date(pool.createdAt).getTime() >= endMs) return false;
    if (filterByPeriodVolume && Number(pool.volume) <= 0) return false;
    return true;
  });

  const { results, errors } = await PromisePool
    .withConcurrency(POOL_REQUEST_CONCURRENCY)
    .for(candidatePools)
    .process(async (pool) => {
      await sleep(POOL_REQUEST_DELAY_MS);
      const response = await requestAtmos<{ poolAddress: string; stats: AtmosPoolStatsRow[] }>(
        `${API_ENDPOINT}/pools/${pool.poolAddress}/stats?startTime=${encodeURIComponent(startTime)}&endTime=${encodeURIComponent(endTime)}`
      );
      const stats = response.data?.stats ?? [];
      return stats
        .filter((row) => {
          const rowMs = Date.parse(row.startTime);
          return rowMs >= startMs && rowMs < endMs;
        })
        .reduce((sum, row) => sum + Number(row.totalVolume ?? 0), 0);
    });

  if (errors.length) throw errors[0]?.raw ?? errors[0];

  const dailyVolume = results.reduce((sum, value) => sum + value, 0);
  return {
    dailyVolume: Math.round(dailyVolume),
  };
};

const adapter: SimpleAdapter = {
  adapter: {
    [CHAIN.SUPRA]: {
      fetch,
      start: "2025-09-23",
    },
  },
};

export default adapter;
