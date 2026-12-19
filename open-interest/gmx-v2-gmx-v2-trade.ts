import request, { gql } from "graphql-request";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

const openinterest_subgraphs: Record<string, string> = {
  [CHAIN.ARBITRUM]: "https://gmx.squids.live/gmx-synthetics-arbitrum:prod/api/graphql",
  [CHAIN.AVAX]: "https://gmx.squids.live/gmx-synthetics-avalanche:prod/api/graphql",
  [CHAIN.BOTANIX]: "https://gmx.squids.live/gmx-synthetics-botanix:prod/api/graphql",
  [CHAIN.MEGAETH]: "https://gmx.squids.live/gmx-synthetics-megaeth:prod/api/graphql",
}

const SNAPSHOT_INTERVAL_SECONDS = 60 * 60
const MAX_SNAPSHOT_LAG_SECONDS = 2 * SNAPSHOT_INTERVAL_SECONDS

const fetchOpenInterest = async (options: FetchOptions) => {
  const endpoint = openinterest_subgraphs[options.chain]

  // Squids writes hourly per-market OI snapshots. A completed daily window closes at the next
  // UTC midnight, so that snapshot timestamp is the end-of-window OI.
  const latestSnapshotQuery = gql`
    query LatestSnapshot($endTimestamp: Int!) {
      fundingBalanceOiSnapshots(
        limit: 1
        orderBy: snapshotTimestamp_DESC
        where: { snapshotTimestamp_lte: $endTimestamp }
      ) {
        snapshotTimestamp
      }
    }
  `
  const latestSnapshotRes = await request(endpoint, latestSnapshotQuery, { endTimestamp: options.endTimestamp })
  const latestSnapshotTimestamp = latestSnapshotRes.fundingBalanceOiSnapshots?.[0]?.snapshotTimestamp
  if (!latestSnapshotTimestamp) {
    throw new Error(`No GMX open-interest snapshot for ${options.chain} at or before ${options.endTimestamp}`)
  }
  if (options.endTimestamp % SNAPSHOT_INTERVAL_SECONDS === 0 && latestSnapshotTimestamp !== options.endTimestamp) {
    throw new Error(`No GMX open-interest snapshot for ${options.chain} at ${options.endTimestamp}`)
  }
  if (options.endTimestamp - latestSnapshotTimestamp > MAX_SNAPSHOT_LAG_SECONDS) {
    throw new Error(`Stale GMX open-interest snapshot for ${options.chain}: ${latestSnapshotTimestamp} for ${options.endTimestamp}`)
  }

  const snapshotQuery = gql`
    query OpenInterestSnapshot($snapshotTimestamp: Int!) {
      fundingBalanceOiSnapshots(
        limit: 1000
        orderBy: snapshotTimestamp_DESC
        where: { snapshotTimestamp_eq: $snapshotTimestamp }
      ) {
        longOpenInterestUsd
        shortOpenInterestUsd
      }
    }
  `
  const res = await request(endpoint, snapshotQuery, { snapshotTimestamp: latestSnapshotTimestamp })
  const snapshots = res.fundingBalanceOiSnapshots || []
  if (!snapshots.length) {
    throw new Error(`No GMX market open-interest rows for ${options.chain} at ${latestSnapshotTimestamp}`)
  }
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
    [CHAIN.ARBITRUM]: { start: '2021-08-31', },
    [CHAIN.AVAX]: { start: '2021-12-22', },
    // GMX sunset Botanix on 2026-08-01 and the chain itself shut down, the botanix squid endpoint now 404s
    [CHAIN.BOTANIX]: { start: '2025-05-30', deadFrom: '2026-08-01', },
    [CHAIN.MEGAETH]: { start: '2026-04-08', },
  }
}

export default adapter;
