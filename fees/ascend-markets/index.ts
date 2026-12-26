import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import fetchURL from "../../utils/fetchURL";

// Ascend Markets (https://perps.ascend.market, https://x.com/AscendPerps): perpetual futures
// placed through Ascend's interface. The fees here are Ascend's OWN builder fee per fill, read
// from Ascend's public aggregate daily series; they are not the venue's trading fee.
//
// Contract: GET /v1/public/stats/daily?from=YYYY-MM-DD&to=YYYY-MM-DD (UTC days, both inclusive)
const STATS_API = "https://pub-beta-api.ascend.market/v1/public/stats/daily";
const TRADING_FEES = "Trading Fees";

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
  if (!Number.isFinite(day.feesUsd) || day.feesUsd < 0) {
    throw new Error(`Ascend Markets stats: invalid fees for ${options.dateString}`);
  }

  const dailyFees = options.createBalances();
  dailyFees.addUSDValue(day.feesUsd, TRADING_FEES);

  return {
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue: dailyFees.clone(),
    dailyProtocolRevenue: dailyFees.clone(),
  };
};

const adapter: SimpleAdapter = {
  version: 1, // daily aggregates; the source cannot split a day into hours
  fetch,
  chains: [CHAIN.OFF_CHAIN],
  start: "2026-10-01", // the fee ledger is complete from this date; August-September are under-recorded
  methodology: {
    Fees: "Builder fees charged by Ascend Markets on perpetual trades placed through its interface.",
    UserFees: "Builder fees paid by traders on perpetual trades placed through Ascend Markets.",
    Revenue: "Builder fees kept by Ascend Markets.",
    ProtocolRevenue: "Builder fees sent to the Ascend Markets treasury.",
  },
  breakdownMethodology: {
    Fees: {
      [TRADING_FEES]: "Builder fee charged on each perpetual trade placed through Ascend Markets.",
    },
    UserFees: {
      [TRADING_FEES]: "Builder fee paid by the trader on each perpetual trade placed through Ascend Markets.",
    },
    Revenue: {
      [TRADING_FEES]: "Builder fee kept by Ascend Markets.",
    },
    ProtocolRevenue: {
      [TRADING_FEES]: "Builder fee sent to the Ascend Markets treasury.",
    },
  },
};

export default adapter;
