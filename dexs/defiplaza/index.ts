import * as sdk from "@defillama/sdk";
import request, { gql } from "graphql-request";
import { FetchResultGeneric, SimpleAdapter, FetchOptions } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import fetchURL from "../../utils/fetchURL";

type RadixPlazaResponse = {
  date: number,
  stateVersion: number,
  totalValueLockedUSD: number,
  volumeUSD: number,
  feesUSD: number,
  royaltiesUSD: number,
  swaps: number
}

const thegraph_endpoints = sdk.graph.modifyEndpoint('4z9FBF12CrfoQJhAkWicqzY2fKYN9QRmuzSsizVXhjKa');
const radix_endpoint = "https://radix.defiplaza.net/api/defillama/volume";
// Days the source published a bad figure; store 0 instead of that day.
const badDays: Record<string, string[]> = {
  [CHAIN.ETHEREUM]: [
    '2024-07-05', // 13:15 UTC swap-logic exploit: the subgraph daily bucket holds ~$43.7M swapUSD from 23 exploit swaps
  ],
  [CHAIN.RADIXDLT]: [
    '2026-10-03',
    '2026-10-17',
  ],
}

const adapter: SimpleAdapter = {

  methodology: {
    Fees: "User pays 0.5% of each swap, double if hopping between pairs is needed.",
    Revenue: "Protocol takes 5ct USD per swap, double if hopping between pairs is needed.",
    SupplySideRevenue: "LPs revenue is 0.5% of each swap, double if hopping between pairs is needed.",
  },
  adapter: {
    [CHAIN.ETHEREUM]: {
      fetch: async (options: FetchOptions): Promise<FetchResultGeneric> => {
        if (badDays[options.chain]?.includes(options.dateString)) {
          return {
            dailyVolume: 0,
            dailyFees: 0,
            dailyUserFees: 0,
            dailySupplySideRevenue: 0,
          }
        }

        const graphData = (await request(thegraph_endpoints, gql`
{
  factories(first: 1) {
    swapCount
    totalTradeVolumeUSD
    totalFeesEarnedUSD
  }
  dailies(first: 1, where:{date_lt: ${options.endTimestamp}, date_gte: ${options.startTimestamp}}, orderBy: date, orderDirection:desc) {
    date
    tradeVolumeUSD
    swapUSD
    feesUSD
  }
}`));
        // The subgraph only writes a dailies row on days with at least one swap.
        if (graphData.dailies.length === 0) {
          return {
            dailyVolume: 0,
            dailyFees: 0,
            dailyUserFees: 0,
            dailySupplySideRevenue: 0,
          }
        }
        const dailySupplySideRevenue = graphData.dailies[0].feesUSD;
        const dailyFees = dailySupplySideRevenue;
        const dailyUserFees = dailyFees;

        return {
          dailyVolume: graphData.dailies[0].tradeVolumeUSD,

          dailyFees,
          dailyUserFees,
          dailySupplySideRevenue
        }
      },
      start: '2021-10-03'
    },
    [CHAIN.RADIXDLT]: {
      fetch: async (options: FetchOptions): Promise<FetchResultGeneric> => {
        const daily: RadixPlazaResponse = (await fetchURL(radix_endpoint + `?timestamp=${options.startTimestamp}`));

        // For a day without a record the API returns the latest earlier one.
        if (daily.date !== options.startTimestamp || badDays[options.chain]?.includes(options.dateString)) {
          return {
            dailyVolume: 0,
            dailyUserFees: 0,
            dailyFees: 0,
            dailyRevenue: 0,
            dailyProtocolRevenue: 0,
            dailySupplySideRevenue: 0,
          }
        }

        const dailySupplySideRevenue = daily.feesUSD;
        const dailyProtocolRevenue = daily.royaltiesUSD;
        const dailyRevenue = dailyProtocolRevenue;
        const dailyFees = dailySupplySideRevenue + dailyRevenue;
        const dailyUserFees = dailyFees;

        return {
          dailyVolume: daily.volumeUSD,
          dailyUserFees,
          dailyFees,
          dailyRevenue,
          dailyProtocolRevenue,
          dailySupplySideRevenue,
        }
      },
      start: '2023-11-24'
    }
  },
};

export default adapter;
