import { Dependencies, SimpleAdapter, FetchOptions } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { queryAllium } from "../helpers/allium";
import { POLYMARKET_FILLS_FILTER } from "../helpers/polymarket";

// Allium polygon.raw.logs lands within ~15 minutes of block time
const INDEXING_DELAY = 60 * 60;

const fetch = async (options: FetchOptions) => {
    if (options.endTimestamp > Date.now() / 1e3 - INDEXING_DELAY) {
        throw new Error('End timestamp is less than 1 hour ago, skipping due to Allium indexing delay');
    }

    const query = `
    WITH fills AS (
        SELECT block_timestamp, topic2 AS maker, topic3 AS taker
        FROM polygon.raw.logs
        WHERE ${POLYMARKET_FILLS_FILTER}
          AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp})
    ),
    first_seen AS (
        SELECT trader, MIN(block_timestamp) AS first_ts
        FROM (
            SELECT block_timestamp, maker AS trader FROM fills
            UNION ALL
            SELECT block_timestamp, taker AS trader FROM fills
        )
        GROUP BY trader
    )
    SELECT COUNT(CASE WHEN first_ts >= TO_TIMESTAMP_NTZ(${options.startTimestamp}) THEN 1 END) AS new_users
    FROM first_seen
    `;

    const [row] = await queryAllium(query);
    if (!row || row.new_users === null || row.new_users === undefined) {
        throw new Error(`No Polymarket new users row for ${options.dateString}`);
    }

    return {
        dailyNewUsers: row.new_users,
    }
}

const adapter: SimpleAdapter = {
    // daily: each run scans the full fill history to find first trades, hourly runs would repeat it 24 times
    version: 1,
    fetch,
    chains: [CHAIN.POLYGON],
    dependencies: [Dependencies.ALLIUM],
    isExpensiveAdapter: true,
    start: "2020-09-30",
};

export default adapter;
