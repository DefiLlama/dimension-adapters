import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { BYZANLINK_CHAINS, fetchDailyVolumeFromByzanlinkAPI } from "../../helpers/aggregators/byzanlink";

const fetch = async (options: FetchOptions) => {
  const dailyVolume = await fetchDailyVolumeFromByzanlinkAPI(options);
  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  adapter: BYZANLINK_CHAINS,
  doublecounted: true,
};

export default adapter;
