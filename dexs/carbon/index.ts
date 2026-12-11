import { FetchOptions, FetchResult, SimpleAdapter, } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import fetchURL from "../../utils/fetchURL";

async function fetch(options: FetchOptions): Promise<FetchResult> {
  const formatDate = () => {
    const todayInUtc = new Date(options.startOfDay * 1000).toUTCString();
    const parts = todayInUtc.split(' ');
    return `${parts[0].replace(',', '')} ${parts[2]} ${parts[1]} ${parts[3]} 00:00:00 GMT+0000 (Coordinated Universal Time)`
  }

  const dailyFees = options.createBalances();
  const dailyVolume = options.createBalances();
  const openInterestAtEnd = options.createBalances();

  const response = await fetchURL("https://app.carbon.inc/analytics");

  const analyticsData = response.match(
    /<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/
  );

  const analyticsJson = JSON.parse(analyticsData[1]);
  const { platformChartsData, intentXFEOIAnalytics } = analyticsJson.props.pageProps;
  const {volumeChart, revenueChart} = platformChartsData;

  const today = formatDate();

  // The charts skip days without trades (CFD markets are closed on weekends, e.g. 2026-10-10/11). Such a day is a
  // real zero only when the cumulative line does not move across the gap; anything else is missing data.
  const dayValue = (rows: any[], name: string): number => {
    const row = rows.find((data: any) => data.time === today);
    if (row) return row.value;
    const sorted = rows.map((data: any) => ({ ...data, ts: Date.parse(data.time) / 1000 })).sort((a, b) => a.ts - b.ts);
    const before = sorted.filter((data) => data.ts < options.startOfDay).pop();
    const after = sorted.find((data) => data.ts > options.startOfDay);
    if (before && after && Math.abs(after.cumulative - after.value - before.cumulative) < 0.01) return 0;
    const range = sorted.length ? `${new Date(sorted[0].ts * 1000).toISOString().slice(0, 10)}..${new Date(sorted[sorted.length - 1].ts * 1000).toISOString().slice(0, 10)}` : 'nothing';
    throw new Error(`carbon: ${name} has no data for ${options.dateString} (the page serves ${range})`);
  };

  Object.values(volumeChart).forEach((value: any) => {
    dailyVolume.addUSDValue(dayValue(value, 'volumeChart'));
  });

  Object.values(revenueChart).forEach((value: any) => {
    dailyFees.addUSDValue(dayValue(value, 'revenueChart'));
  });

  Object.values(intentXFEOIAnalytics).forEach((value: any) => {
    const row = value.find((data: any) => data.date === options.dateString);
    if (!row) throw new Error(`carbon: no open interest row for ${options.dateString}`);
    openInterestAtEnd.addUSDValue(+row.totalOI);
  });

  return {
    dailyVolume,
    dailyFees,
    dailyRevenue: dailyFees,
    dailyProtocolRevenue: dailyFees,
    openInterestAtEnd,
  };
};

const methodology = {
  Fees: "Perp trading fees paid by users",
  Revenue: "All the trading fees are revenue",
  ProtocolRevenue: "All the trading fees go to protocol",
}

const adapter: SimpleAdapter = {
  version: 1,
  adapter: {
    [CHAIN.BASE]: {
      fetch,
      start: "2023-11-01",
    },
  },
  methodology,
};

export default adapter;
