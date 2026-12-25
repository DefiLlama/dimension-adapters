import { Dependencies, SimpleAdapter, FetchOptions } from "../adapters/types";
import { queryAllium } from "../helpers/allium";
import { CHAIN } from "../helpers/chains";
import { POLYMARKET_EXCHANGE_V3, POLYMARKET_FILLS_FILTER } from "../helpers/polymarket";

// tx + gas are measured against direct interactions with these contracts
const contractAddresses = [
    '0x4D97DCd97eC945f40cF65F87097ACe5EA0476045', // Ctf
    '0xd91E80cF2E7be2e162c6513ceD06f1dD0dA35296', // NegRiskCtf
    '0xE111180000d2663C0091e4f400237545B87B996B', // CtfV2
    '0xe2222d279d744050d28e00520010520000310F59', // NegRiskCtfV2
    POLYMARKET_EXCHANGE_V3,
    '0x006F54F7f9A22e0000CC2AB60031000000ae9fEF', // PositionManager
    '0x12121212006e4CD160D18e3f00711DA5c3372600', // Router
]

const fetch = async (options: FetchOptions) => {
    const window = `block_timestamp >= TO_TIMESTAMP_NTZ(${options.startTimestamp}) AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp})`
    const [row] = await queryAllium(`
    WITH traders AS (
        SELECT topic2 AS trader FROM polygon.raw.logs WHERE ${POLYMARKET_FILLS_FILTER} AND ${window}
        UNION
        SELECT topic3 AS trader FROM polygon.raw.logs WHERE ${POLYMARKET_FILLS_FILTER} AND ${window}
    ),
    contract_txs AS (
        SELECT
            SUM(receipt_gas_used * gas_price) / 1e18 AS total_gas,
            COUNT(*) AS total_transactions
        FROM polygon.raw.transactions
        WHERE to_address IN (${contractAddresses.map(a => `'${a.toLowerCase()}'`).join(', ')})
          AND ${window}
    )
    SELECT
        (SELECT COUNT(*) FROM traders) AS active_users,
        total_gas,
        total_transactions,
        EXISTS (
            SELECT 1 FROM polygon.raw.logs
            WHERE block_timestamp >= TO_TIMESTAMP_NTZ(${options.endTimestamp})
              AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp + 3600})
        ) AS is_indexed
    FROM contract_txs
    `);

    if (!row?.is_indexed || !row.active_users)
        throw new Error(`polymarket: Allium has no complete Polygon data for ${options.dateString}`)

    return {
        dailyActiveUsers: row.active_users,
        dailyTransactionsCount: row.total_transactions,
        dailyGasUsed: row.total_gas,
    }
}

const adapter: SimpleAdapter = {
    // daily: distinct users can't be summed across hourly runs
    version: 1,
    fetch,
    chains: [CHAIN.POLYGON],
    dependencies: [Dependencies.ALLIUM],
    isExpensiveAdapter: true,
    start: "2020-09-30",
};

export default adapter;
