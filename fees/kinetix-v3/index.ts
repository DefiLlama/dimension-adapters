import { gql, request } from "graphql-request";
import { Adapter, FetchOptions } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";

import { getTimestampAtStartOfDayUTC } from "../../utils/date";

const endpoints = {
  // [CHAIN.KAVA]: "https://the-graph.kava.io/subgraphs/name/kinetixfi/v3-subgraph", // subgraph stale since April 2024, protocol winding down
  [CHAIN.BASE]:
    "https://api.studio.thegraph.com/query/55804/kinetixfi-base-v3/version/latest",
};

interface IFeeStat {
  cumulativeFeeUsd: string;
  feeUsd: string;
  id: string;
}

const fetch = async (options: FetchOptions) => {
  const todaysTimestamp = getTimestampAtStartOfDayUTC(options.toTimestamp);
  const period = "daily";

  const graphQuery = gql`{
        feeStats(where: {timestamp: ${todaysTimestamp}, period: "${period}"}) {
          id
          timestamp
          period
          cumulativeFee
          cumulativeFeeUsd
          feeUsd
        }
      }`;

  const response = await request(endpoints[options.chain], graphQuery);
  const feeStats: IFeeStat[] = response.feeStats;

  let dailyFeeUSD = BigInt(0);

  feeStats.forEach((fee) => {
    dailyFeeUSD += BigInt(fee.feeUsd);
  });

  const finalDailyFee = parseInt(dailyFeeUSD.toString()) / 1e18;

  return {
    timestamp: todaysTimestamp,
    dailyFees: finalDailyFee.toString(),
  };
};

const adapter: Adapter = {
  version: 1,
  deadFrom: "2025-12-03", // Kinetix announced its wind-down: https://x.com/KinetixFi/status/1996244861368795415
  methodology: {
    Fees: "Each pool charges between 0.01% to 1% fee",
    UserFees: "Users pay between 0.01% to 1% fee",
    Revenue: "0 to 1/4 of the fee goes to treasury",
    ProtocolRevenue: "Treasury receives a share of the fees",
    SupplySideRevenue:
      "Liquidity providers get most of the fees of all trades in their pools",
  },
  adapter: {
    // [CHAIN.KAVA]: {
    //   fetch,
    //   start: '2023-08-15', // Tuesday, August 15, 2023 12:00:00 AM
    // },
    [CHAIN.BASE]: {
      fetch,
      start: "2024-05-08", //  Wednesday, May 8, 2024 12:00:00 AM
    },
  },
};

export default adapter;
