import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import fetchURL from "../utils/fetchURL";

const fetch = async ({ dateString, endTimestamp }: FetchOptions) => {
  // API days are US Eastern and end by 05:00 UTC; an open day returns a partial total
  if (Date.now() / 1e3 < endTimestamp + 6 * 60 * 60)
    throw new Error(`4casters volume for ${dateString} is not final yet`);

  const { data } = await fetchURL(`https://api.4casters.io/public/getMatchedVolume?startDate=${dateString}&endDate=${dateString}`);

  return {
    dailyVolume: data.matchedVolume / 2,
    dailyNotionalVolume: data.matchedVolume,
  };
};

const methodology = {
  Volume: "USD stakes matched on the 4casters exchange, counted as (taker stake + maker stake) / 2, before commission.",
  NotionalVolume: "Both sides of each match (taker stake + maker stake), before commission.",
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.OFF_CHAIN],
  start: "2021-08-01",
  methodology,
};

export default adapter;
