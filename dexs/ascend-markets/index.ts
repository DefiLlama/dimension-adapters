import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import fetchURL from "../../utils/fetchURL";

// Ascend Markets (https://perps.ascend.market, https://x.com/AscendPerps): perpetual futures
// placed through Ascend's interface. Orders are matched and positions are held by a third-party
// venue; this adapter reads Ascend's own public, aggregate daily series, so the listing is the
// slice of activity Ascend routed and not the venue's whole book.
//
// Contract: GET /v1/public/stats/daily?from=YYYY-MM-DD&to=YYYY-MM-DD (UTC days, both inclusive)
const STATS_API = "https://pub-beta-api.ascend.market/v1/public/stats/daily";

interface DayStats {
  date: string;
  volumeUsd: number;
  feesUsd: number;
  openInterestUsd: number;
}

interface StatsResponse {
  schema: string;
  timezone: string;
  unit: string;
  days: DayStats[];
}

const fetch = async (options: FetchOptions) => {
  const res: StatsResponse = await fetchURL(
    `${STATS_API}?from=${options.dateString}&to=${options.dateString}`,
  );
  if (res?.schema !== "ascend-public-stats/v1" || res?.timezone !== "UTC" || res?.unit !== "USD") {
    throw new Error(`Ascend Markets stats: unexpected response shape for ${options.dateString}`);
  }
  const day = res.days?.find((d) => d.date === options.dateString);
  if (!day) throw new Error(`Ascend Markets stats: no row for ${options.dateString}`);
  if (!Number.isFinite(day.volumeUsd) || day.volumeUsd < 0) {
    throw new Error(`Ascend Markets stats: invalid volume for ${options.dateString}`);
  }
  if (!Number.isFinite(day.openInterestUsd) || day.openInterestUsd < 0) {
    throw new Error(`Ascend Markets stats: invalid open interest for ${options.dateString}`);
  }

  const dailyVolume = options.createBalances();
  dailyVolume.addUSDValue(day.volumeUsd);
  const openInterestAtEnd = options.createBalances();
  openInterestAtEnd.addUSDValue(day.openInterestUsd);

  return { dailyVolume, openInterestAtEnd };
};

const adapter: SimpleAdapter = {
  version: 1, // daily aggregates; the source cannot split a day into hours
  fetch,
  // Orders match and positions are held off-chain; only deposits and withdrawals touch a chain.
  chains: [CHAIN.OFF_CHAIN],
  start: "2026-10-01", // the fee ledger is complete from this date; August-September are under-recorded
  doublecounted: true, // the same trades are counted by the venue that settles them
  methodology: {
    Volume:
      "Taker-side notional value of perpetual trades placed through Ascend Markets, one side per trade, in USD. Gross of fees; liquidations are excluded.",
    OpenInterest:
      "Value of open perpetual positions at the end of each UTC day, one-sided, marked at each market's daily mark price, taken at the UTC close.",
  },
};

export default adapter;