import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import fetchURL from "../utils/fetchURL";

type OrbsDailyRow = {
  evt_date?: string;
  key?: string;
  daily_total_calculated_value: number | null;
  cumulative_total_calculated_value: number;
};

const CUMULATIVE_TOLERANCE = 1e-6;

const getDate = (row: OrbsDailyRow) => row.evt_date ?? row.key ?? "";

const hasNoActivityBetween = (previous: OrbsDailyRow, next: OrbsDailyRow) => {
  const previousCumulative = Number(previous.cumulative_total_calculated_value);
  const nextCumulative = Number(next.cumulative_total_calculated_value);
  const nextDaily = next.daily_total_calculated_value == null ? 0 : Number(next.daily_total_calculated_value);
  return (
    Number.isFinite(previousCumulative) &&
    Number.isFinite(nextCumulative) &&
    Number.isFinite(nextDaily) &&
    Math.abs(nextCumulative - previousCumulative - nextDaily) < CUMULATIVE_TOLERANCE
  );
};

const fetch = async (options: FetchOptions) => {
  const dailyResult = await fetchURL(
    "https://hub.orbs.network/analytics-daily/v1",
  );
  const rows: OrbsDailyRow[] = [...(dailyResult?.result?.rows ?? [])]
    .sort((a, b) => getDate(a).localeCompare(getDate(b)));

  const targetIndex = rows.findIndex((row) => getDate(row) === options.dateString);
  if (targetIndex >= 0) {
    const row = rows[targetIndex];
    if (row.daily_total_calculated_value != null) {
      return {
        dailyVolume: row.daily_total_calculated_value,
      };
    }
    const previous = rows[targetIndex - 1];
    if (previous && hasNoActivityBetween(previous, row)) {
      return { dailyVolume: 0 };
    }
    throw new Error(`No data found for date ${options.dateString}`);
  }

  const nextIndex = rows.findIndex((row) => getDate(row) > options.dateString);
  const previous = nextIndex > 0 ? rows[nextIndex - 1] : undefined;
  const next = nextIndex >= 0 ? rows[nextIndex] : undefined;
  if (previous && next && hasNoActivityBetween(previous, next)) {
    return { dailyVolume: 0 };
  }

  throw new Error(`No data found for date ${options.dateString}`);
}

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.POLYGON],
  start: '2023-09-18',
}

export default adapter;
