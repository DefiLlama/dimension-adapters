import type { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import fetchURL from "../../utils/fetchURL";

const LOTUS_BASE = process.env.LOTUS_API_BASE ?? "https://lotus-api.lotusfinance.xyz";
const LOTUS_PATH = "/contract/performance";
const INTERVAL = "1d";
const STALE_LOOKBACK_DAYS = 7;

const fetch = async (options: FetchOptions) => {
  const startTimestamp = options.startTimestamp;
  const endTimestamp = options.endTimestamp;
  const dailyVolume = options.createBalances();

  const extendedStartTime = (startTimestamp - STALE_LOOKBACK_DAYS * 86400) * 1000;
  const qs = new URLSearchParams({
    startTime: String(extendedStartTime),
    endTime: String(endTimestamp * 1000),
    interval: INTERVAL,
  }).toString();

  const data = await fetchURL(`${LOTUS_BASE}${LOTUS_PATH}?${qs}`);

  const rows: any[][] = (Array.isArray(data) ? data : [])
    .filter((row: any) => Array.isArray(row) && row.length >= 5)
    .sort((a: any, b: any) => Number(a[0]) - Number(b[0]));

  let currentRow: any[] | null = null;
  let previousRow: any[] | null = null;

  for (const row of rows) {
    const ts = Number(row[0]) / 1000;

    if (ts >= startTimestamp && ts < endTimestamp) {
      currentRow = row;
    } else if (ts < startTimestamp) {
      previousRow = row;
    }
  }

  if (!currentRow || !previousRow) {
    throw new Error(`lotus api returned no rows for ${options.dateString}`);
  }

  const [, currentTvl, currentCumVolume] = currentRow;
  const [, previousTvl, previousCumVolume] = previousRow;

  const currentCumVolumeUsd = Number(currentCumVolume);
  const previousCumVolumeUsd = Number(previousCumVolume);
  const volumeDelta = currentCumVolumeUsd - previousCumVolumeUsd;
  const roundingTolerance = Number.EPSILON * Math.max(Math.abs(currentCumVolumeUsd), Math.abs(previousCumVolumeUsd));
  if (!Number.isFinite(currentCumVolumeUsd) || !Number.isFinite(previousCumVolumeUsd) || volumeDelta < -roundingTolerance) {
    throw new Error(`lotus api returned an invalid cumulative volume for ${options.dateString}`);
  }

  const dailyVolumeUsd = volumeDelta > roundingTolerance ? volumeDelta : 0;
  if (dailyVolumeUsd === 0 && currentTvl === previousTvl) {
    throw new Error(`lotus api feed is stale: identical snapshot for consecutive days around ${options.dateString}`);
  }

  const counterMoved = rows.some((row, i) => {
    if (i === 0) return false;
    const cur = Number(row[2]);
    const prev = Number(rows[i - 1][2]);
    return Math.abs(cur - prev) > Number.EPSILON * Math.max(Math.abs(cur), Math.abs(prev));
  });
  if (dailyVolumeUsd === 0 && !counterMoved) {
    throw new Error(`lotus api cumulative volume has not moved in the ${STALE_LOOKBACK_DAYS} days ending ${options.dateString}: ${currentCumVolumeUsd}`);
  }

  dailyVolume.addUSDValue(dailyVolumeUsd);

  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 1, // daily rows API, cumulative delta per day
  fetch,
  chains: [CHAIN.SUI],
  start: "2025-06-28",
};

export default adapter;
