import request, { gql } from "graphql-request";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

const openinterest_subgraphs: Record<string, string> = {
  [CHAIN.ARBITRUM]: "https://gmx.squids.live/gmx-synthetics-arbitrum:prod/api/graphql",
  [CHAIN.AVAX]: "https://gmx.squids.live/gmx-synthetics-avalanche:prod/api/graphql",
  [CHAIN.BOTANIX]: "https://gmx.squids.live/gmx-synthetics-botanix:prod/api/graphql",
  [CHAIN.MEGAETH]: "https://gmx.squids.live/gmx-synthetics-megaeth:prod/api/graphql",
}

const fetchOpenInterest = async (options: FetchOptions) => {
  const snapshotTimestamp = Math.floor(options.endTimestamp / 3600) * 3600
  const query = gql`
    query OpenInterestSnapshot($snapshotTimestamp: Int!) {
      fundingBalanceOiSnapshots(limit: 1000, where: { snapshotTimestamp_eq: $snapshotTimestamp }) {
        longOpenInterestUsd
        shortOpenInterestUsd
      }
    }
  `
  const res = await request(openinterest_subgraphs[options.chain], query, { snapshotTimestamp })
  const snapshots = res.fundingBalanceOiSnapshots || []
  if (!snapshots.length) throw new Error(`No GMX open-interest snapshot for ${options.chain} at ${snapshotTimestamp}`)
  const longOI = snapshots.reduce((acc: number, m: any) => acc + Number(m.longOpenInterestUsd), 0)
  const shortOI = snapshots.reduce((acc: number, m: any) => acc + Number(m.shortOpenInterestUsd), 0)
  // Pool venue: every position is its own contract against the pool (longs and shorts are not
  // matched against each other), so long + short counts each open position exactly once.
  return longOI + shortOI
}

const fetch = async (options: FetchOptions) => {
  const openInterestAtEnd = await fetchOpenInterest(options) / (10 ** 30)
  return { openInterestAtEnd }
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: false, // Open interest is a snapshot at the window end; hourly pulls would sum it
  fetch,
  adapter: {
    [CHAIN.ARBITRUM]: { start: '2023-07-05', },
    [CHAIN.AVAX]: { start: '2023-07-14', },
    // GMX sunset Botanix on 2026-08-01 and the chain itself shut down, the botanix squid endpoint now 404s
    [CHAIN.BOTANIX]: { start: '2025-05-30', deadFrom: '2026-08-01', },
    [CHAIN.MEGAETH]: { start: '2026-04-08', },
  }
}

export default adapter;
