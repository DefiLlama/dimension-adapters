import { SimpleAdapter, FetchOptions } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { assertIndexed, indexerWindow, queryChainTransactions, queryClickhouse, TX_FEE_WEI } from "../helpers/indexer";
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
    await assertIndexed(options, 'logs')
    const [[fills], txs] = await Promise.all([
        queryClickhouse<any>(`
            SELECT uniqExactArray([topic2, topic3]) AS active_users
            FROM evm_indexer.logs
            WHERE chain = ${options.api.chainId} AND ${indexerWindow(options)} AND ${POLYMARKET_FILLS_FILTER}
        `),
        queryChainTransactions(options, `toString(sum(${TX_FEE_WEI})) AS total_gas, count() AS total_transactions`, {
            where: `to_address IN (${contractAddresses.map(a => `'${a.toLowerCase()}'`).join(', ')})`,
        }),
    ])

    if (!Number(fills?.active_users))
        throw new Error(`polymarket: no fills on ${options.dateString}`)

    return {
        dailyActiveUsers: fills.active_users,
        dailyTransactionsCount: txs.total_transactions,
        dailyGasUsed: Number(txs.total_gas) / 1e18,
    }
}

const adapter: SimpleAdapter = {
    // daily: distinct users can't be summed across hourly runs
    version: 1,
    fetch,
    chains: [CHAIN.POLYGON],
    start: "2020-09-30",
};

export default adapter;
