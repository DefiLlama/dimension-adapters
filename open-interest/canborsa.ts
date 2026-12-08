import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import fetchURL from "../utils/fetchURL";

/*
 * Canborsa perpetuals on Canton Network: open interest at the close of each UTC day.
 *
 * Source: GET https://app.canborsa.com/api/open/v1/perpetuals/daily?date=YYYY-MM-DD
 * The venue snapshots every market just after UTC midnight: the open interest the day closed with.
 * Each open position is counted once, at the mark price; total = longs + shorts.
 * Days before the snapshots started (2026-12-07) answer null, which is an error here.
 */

const API = "https://app.canborsa.com/api/open/v1/perpetuals";

type DailyMarket = {
  symbol: string;
  openInterestEndUsd: string | null;
  longOpenInterestEndUsd: string | null;
  shortOpenInterestEndUsd: string | null;
};

type DailyResponse = { date: string; complete: boolean; markets: DailyMarket[] };

const fetch = async (options: FetchOptions) => {
  const date = options.dateString;
  const day: DailyResponse = await fetchURL(`${API}/daily?date=${date}`);

  if (day?.date !== date || !day.complete) throw new Error(`canborsa: day ${date} is not closed yet`);

  // A market delisted during the day traded but has no snapshot at the close: only snapshotted markets count.
  const snapshotted = day.markets.filter((m) => m.openInterestEndUsd !== null);

  if (!snapshotted.length) throw new Error(`canborsa: no open interest snapshot at the close of ${date}`);

  const sum = (field: keyof DailyMarket) => snapshotted.reduce((total, m) => total + Number(m[field]), 0);

  return {
    openInterestAtEnd: sum("openInterestEndUsd"),
    longOpenInterestAtEnd: sum("longOpenInterestEndUsd"),
    shortOpenInterestAtEnd: sum("shortOpenInterestEndUsd"),
  };
};

const methodology = {
  OpenInterest:
    "USD value of all open perpetual positions, longs plus shorts, each position counted once at the mark price, snapshotted just after each UTC midnight.",
};

const adapter: SimpleAdapter = {
  // The source keeps one snapshot per UTC day, so the adapter is daily.
  version: 1,
  fetch,
  chains: [CHAIN.CANTON],
  start: "2026-12-07", // first day with a snapshot at its close
  methodology,
};

export default adapter;
