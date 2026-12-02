import { PromisePool } from "@supercharge/promise-pool";
import { FetchOptions, FetchResult, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";
import fetchURL from "../utils/fetchURL";

const API = "https://api.tradecraft.fi/v1";
const HOUR_SEC = 3600;
const POOL_COUNT_MAX = 500;
const POOL_CONCURRENCY = 4;
// volume_history?window=week serves the last 168 hours
const HISTORY_POINTS_MAX = 168;
// late swaps still land in a closed hour's bucket for up to an hour
const SETTLE_SEC = 3600;
const PERCENT = 100;

const LP_LABEL = "Swap Fees To LPs";
const PROTOCOL_LABEL = "Swap Fees To Protocol";

type V4Pool = { token1: string; token2: string; lp_token_name: string; lp_fee_percent: number; operator_fee_percent: number };
type FeeRates = { lpRate: number; protocolRate: number };
type PoolVolume = { volumeUsd: number; rates: FeeRates };

const isRate = (rate: number) => Number.isFinite(rate) && rate >= 0 && rate < 0.05;

function v4Rates(pool: V4Pool): FeeRates {
  const rates = { lpRate: pool.lp_fee_percent / PERCENT, protocolRate: pool.operator_fee_percent / PERCENT };
  if (!isRate(rates.lpRate) || !isRate(rates.protocolRate)) throw new Error(`tradecraft: bad fee rates for ${pool.lp_token_name}`);
  return rates;
}

// sums the hourly buckets starting in [startTs, endTs)
async function v4PoolVolume(pool: V4Pool, startTs: number, endTs: number): Promise<PoolVolume> {
  const path = `${encodeURIComponent(pool.token1)}/${encodeURIComponent(pool.token2)}`;
  const res = await fetchURL(`${API}/volume_history/${path}?window=week`);
  const points = res?.history;
  if (res?.pool_id !== pool.lp_token_name || res?.window !== "week" || !Array.isArray(points) || points.length === 0 || points.length > HISTORY_POINTS_MAX)
    throw new Error(`tradecraft: malformed volume history for ${pool.lp_token_name}`);
  let volumeUsd = 0;
  let previousTs = -1;
  for (const point of points) {
    const ts = Date.parse(point?.timestamp) / 1000;
    const usd = point?.volume_usd;
    if (!Number.isInteger(ts) || ts % HOUR_SEC !== 0 || (previousTs >= 0 && ts !== previousTs + HOUR_SEC))
      throw new Error(`tradecraft: non-contiguous hourly buckets for ${pool.lp_token_name} at ${point?.timestamp}`);
    if (typeof usd !== "number" || !Number.isFinite(usd) || usd < 0)
      throw new Error(`tradecraft: bad volume_usd for ${pool.lp_token_name} at ${point.timestamp}`);
    if (ts >= startTs && ts < endTs) volumeUsd += usd;
    previousTs = ts;
  }
  const firstNeededTs = Math.ceil(startTs / HOUR_SEC) * HOUR_SEC;
  const lastNeededTs = Math.ceil(endTs / HOUR_SEC) * HOUR_SEC - HOUR_SEC;
  const firstServedTs = Date.parse(points[0].timestamp) / 1000;
  if (firstNeededTs < firstServedTs || lastNeededTs > previousTs)
    throw new Error(`tradecraft: the API serves ${points[0].timestamp} to ${points[points.length - 1].timestamp} only, the window is outside it`);
  return { volumeUsd, rates: v4Rates(pool) };
}

function v7Rates(pool: any): FeeRates {
  const fee = Number(pool?.fee);
  const carve = Number(pool?.feeProtocol);
  const source = pool?.operatorFeeSource;
  // single-instrument operator fee is a rate on volume, the input carve a share of the LP fee
  const singleRate = source?.tag === "OperatorFeeSingleInstrument" ? Number(source.Value?.rate) : 0;
  if (source && source.tag !== "OperatorFeeSingleInstrument" && source.tag !== "OperatorFeeInputCarve")
    throw new Error(`tradecraft: unknown V7 operator fee source ${source.tag}`);
  if (!isRate(fee) || !Number.isFinite(carve) || carve < 0 || carve >= 1 || !isRate(singleRate))
    throw new Error(`tradecraft: bad V7 fee config for ${pool?.ammId}`);
  return { lpRate: fee * (1 - carve), protocolRate: fee * carve + singleRate };
}

// V7 pools trade on the regulated tape, its daily rows are clipped to the window
async function v7Volumes(startTs: number, endTs: number): Promise<PoolVolume[]> {
  const from = new Date(startTs * 1000).toISOString();
  const to = new Date(endTs * 1000).toISOString();
  const [tape, pools] = await Promise.all([fetchURL(`${API}/v7/tape?from=${from}&to=${to}&limit=1000`), fetchURL(`${API}/v7/pools`)]);
  if (Date.parse(tape?.window?.from) !== startTs * 1000 || Date.parse(tape?.window?.to) !== endTs * 1000 || !Array.isArray(tape?.daily) || !Array.isArray(pools))
    throw new Error("tradecraft: malformed V7 tape response");
  const poolsById = new Map(pools.map((pool: any) => [pool.ammId, pool]));
  const tapePoolIds = new Set((tape.pools ?? []).map((row: any) => row?.pool?.ammId));
  for (const ammId of poolsById.keys()) if (!tapePoolIds.has(ammId)) throw new Error(`tradecraft: V7 pool ${ammId} is not on the tape`);
  const dailyUsd = new Map<string, number>();
  for (const row of tape.daily) {
    const usd = Number(row?.usdVolume);
    if (!Number.isFinite(usd) || usd < 0 || !poolsById.has(row?.pool?.ammId)) throw new Error(`tradecraft: bad V7 daily row ${row?.day}`);
    dailyUsd.set(row.pool.ammId, (dailyUsd.get(row.pool.ammId) ?? 0) + usd);
  }
  return [...dailyUsd.entries()].map(([ammId, volumeUsd]) => ({ volumeUsd, rates: v7Rates(poolsById.get(ammId)) }));
}

const fetch = async (options: FetchOptions): Promise<FetchResult> => {
  const { startTimestamp, endTimestamp } = options;
  if (Date.now() / 1000 < endTimestamp + SETTLE_SEC) throw new Error("tradecraft: the window closed less than an hour ago, its buckets can still change");
  const pools: V4Pool[] = (await fetchURL(`${API}/pools`))?.pools;
  if (!Array.isArray(pools) || pools.length === 0 || pools.length > POOL_COUNT_MAX) throw new Error("tradecraft: malformed pool list");

  const { results: v4 } = await PromisePool.withConcurrency(POOL_CONCURRENCY)
    .for(pools)
    .handleError((error) => { throw error; })
    .process((pool) => v4PoolVolume(pool, startTimestamp, endTimestamp));
  if (v4.length !== pools.length) throw new Error("tradecraft: missing pool results");
  const v7 = await v7Volumes(startTimestamp, endTimestamp);

  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const dailyRevenue = options.createBalances();
  for (const { volumeUsd, rates } of [...v4, ...v7]) {
    dailyVolume.addUSDValue(volumeUsd);
    dailyFees.addUSDValue(volumeUsd * (rates.lpRate + rates.protocolRate), METRIC.SWAP_FEES);
    dailySupplySideRevenue.addUSDValue(volumeUsd * rates.lpRate, LP_LABEL);
    dailyRevenue.addUSDValue(volumeUsd * rates.protocolRate, PROTOCOL_LABEL);
  }

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailySupplySideRevenue,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
  };
};

const methodology = {
  Volume: "USD value of swaps on every Tradecraft pool, from Tradecraft's hourly per-pool volume (constant-product pools) and its regulated trading tape (concentrated-liquidity pools). Tradecraft prices swaps through a CC, USDCx or SBC leg, so pools without one of those tokens count as zero.",
  Fees: "Swap fees charged on-ledger by each pool, 0.30% of the swap today (0.20% to liquidity providers and 0.10% to the operator), read per pool from Tradecraft's pool fee settings. Small-trade rebates that Tradecraft pays back outside the pools are not deducted.",
  UserFees: "Swap fees paid by traders on each Tradecraft swap, before any small-trade rebate paid back outside the pools.",
  SupplySideRevenue: "The liquidity provider share of swap fees, which stays in the pool reserves.",
  Revenue: "The operator share of swap fees kept by Tradecraft, before small-trade rebates paid back outside the pools.",
  ProtocolRevenue: "The operator share of swap fees credited to Tradecraft's venue, before small-trade rebates paid back outside the pools.",
};

const breakdownMethodology = {
  Fees: { [METRIC.SWAP_FEES]: "Swap fees charged on-ledger by each pool at its configured LP plus operator rate." },
  UserFees: { [METRIC.SWAP_FEES]: "Swap fees paid by traders on each swap." },
  SupplySideRevenue: { [LP_LABEL]: "The liquidity provider share of swap fees, kept in the pool reserves." },
  Revenue: { [PROTOCOL_LABEL]: "The operator share of swap fees, credited to Tradecraft's venue." },
  ProtocolRevenue: { [PROTOCOL_LABEL]: "The operator share of swap fees, credited to Tradecraft's venue." },
};

const adapter: SimpleAdapter = {
  version: 2,
  // prod hourly slices would hit the settle guard, daily windows end 2h before the run
  pullHourly: false,
  fetch,
  chains: [CHAIN.CANTON],
  start: "2026-11-25",
  methodology,
  breakdownMethodology,
};

export default adapter;
