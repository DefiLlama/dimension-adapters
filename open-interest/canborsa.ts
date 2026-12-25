import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import fetchURL from "../utils/fetchURL";

// The daily row for date D holds each market's open interest snapshotted just after D+1 00:00 UTC
const API = "https://app.canborsa.com/api/open/v1/perpetuals";

const fetch = async (options: FetchOptions) => {
  const day = await fetchURL(`${API}/daily?date=${options.dateString}`);
  if (!day?.complete) throw new Error(`canborsa: day ${options.dateString} is not closed yet`);

  // markets delisted during the day have no snapshot
  const markets = day.markets.filter((m: any) => m.openInterestEndUsd !== null);
  if (!markets.length) throw new Error(`canborsa: no open interest snapshot for ${options.dateString}`);

  const sum = (field: string) => markets.reduce((total: number, m: any) => total + Number(m[field]), 0);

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
  // the source keeps one snapshot per UTC day
  version: 1,
  fetch,
  chains: [CHAIN.OFF_CHAIN],
  start: "2026-12-07",
  methodology,
};

export default adapter;
