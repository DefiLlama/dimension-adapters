import { FetchOptions, ProtocolType, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { httpGet } from "../utils/fetchURL";

const LABEL_MINING = "Mining rewards";

// Zcash allocates 80% of every block subsidy to miners across all eras (Founders' Reward,
// ZIP 1014 Canopy Dev Fund, ZIP 1015 NU6, and ZIP 1016 NU6.1/NU7); the remaining 20% goes
// to ecosystem funding / the Deferred Dev Fund Lockbox.
// Ref: https://zips.z.cash/zip-1015 , https://zips.z.cash/zip-1016
const MINER_SUBSIDY_SHARE = 0.8;

const fetch = async (options: FetchOptions) => {
  const dailyTokenIncentives = options.createBalances();

  const res = await httpGet(
    `https://community-api.coinmetrics.io/v4/timeseries/asset-metrics?assets=zec&metrics=IssTotNtv&start_time=${options.dateString}&end_time=${options.dateString}&frequency=1d`
  );

  const todaysData = res?.data?.find(
    (item: any) => item.time === `${options.dateString}T00:00:00.000000000Z`
  );
  if (!todaysData || todaysData.IssTotNtv == null) {
    throw new Error(`No CoinMetrics ZEC issuance data found for ${options.dateString}`);
  }

  const totalIssuance = Number(todaysData.IssTotNtv);
  if (!Number.isFinite(totalIssuance) || totalIssuance <= 0) {
    throw new Error(`Invalid CoinMetrics ZEC issuance value for ${options.dateString}: ${todaysData.IssTotNtv}`);
  }

  const minerRewards = totalIssuance * MINER_SUBSIDY_SHARE;
  dailyTokenIncentives.addCGToken("zcash", minerRewards, LABEL_MINING);

  return { dailyTokenIncentives };
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.ZEC],
  start: "2016-10-28",
  protocolType: ProtocolType.CHAIN,
  methodology: {
    TokenIncentives:
      "Tracks the 80% miner share of ZEC block subsidies issued daily, sourced from CoinMetrics total native issuance (IssTotNtv) and excluding the 20% dev fund / lockbox allocation.",
  },
  breakdownMethodology: {
    TokenIncentives: {
      [LABEL_MINING]:
        "80% of daily ZEC block subsidies issued to Proof-of-Work miners.",
    },
  },
};

export default adapter;
