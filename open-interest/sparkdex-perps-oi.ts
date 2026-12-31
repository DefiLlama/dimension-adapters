import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import fetchURL from "../utils/fetchURL";

const API = "https://api.sparkdex.ai/perps/v2/trading-stats/daily";
const DAY = 86400;

const LOOKBACK = 30 * DAY;

const fetch = async (options: FetchOptions) => {
  const res = await fetchURL(
    `${API}?from=${options.startOfDay - LOOKBACK}&to=${options.startOfDay}&format=open_interest&chainId=14&dex=SparkDEX`
  );

  // a daily row only exists on days with trades and holds the OI after that day's last trade
  const item = res.data.filter((stat: any) => stat.timestamp <= options.startOfDay).pop();
  if (!item) throw new Error(`No SparkDEX OI data for ${options.dateString}`);

  return {
    // openInterest is long + short. Pool venue: every position is its own contract against the pool
    // (longs and shorts are not matched against each other), so the total counts each open position
    // exactly once.
    openInterestAtEnd: item.openInterest,
    longOpenInterestAtEnd: item.longOpenInterest,
    shortOpenInterestAtEnd: item.shortOpenInterest,
  };
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.FLARE],
  start: "2025-10-16",
};

export default adapter;
