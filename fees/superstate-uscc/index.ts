import ADDRESSES from '../../helpers/coreAssets.json'
import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { queryAllium } from "../../helpers/allium";
import * as sdk from "@defillama/sdk";

const USCC: Record<string, string> = {
    [CHAIN.ETHEREUM]: "0x14d60e7fdc0d71d8611742720e4c50e7a974020c",
    [CHAIN.PLUME]: ADDRESSES.plume_mainnet.USCC,
    [CHAIN.SOLANA]: "BTRR3sj1Bn2ZjuemgbeQ6SCtf84iXS81CS7UDTSxUCaK",
};
// first transaction on the mint: 67RgHoTvQJWiEnsF2UEs1nXygUFo3wRMzpiGYSZD7VTkRWq7skA52SCpeUCvJUA9NcpFidZmbnSNfnEDCSKcshwn
const SOLANA_MINT_CREATED = "2025-07-16";
const USCC_CHAINLINK_ORACLE = "0xAfFd8F5578E8590665de561bdE9E7BAdb99300d9";

async function getPrices(timestamp: number): Promise<number> {
    const api = new sdk.ChainApi({ chain: CHAIN.ETHEREUM, timestamp })
    await api.getBlock()

    const price = await api.call({
        abi: "uint256:latestAnswer",
        target: USCC_CHAINLINK_ORACLE,
    });
    return price / 1e6;
}

async function getSolanaSupply(endTimestamp: number): Promise<number> {
    const rows = await queryAllium(`
        WITH checks AS (
            SELECT EXISTS (SELECT 1 FROM solana.assets.balances
                WHERE block_timestamp >= TO_TIMESTAMP_NTZ(${endTimestamp})
                    AND block_timestamp < TO_TIMESTAMP_NTZ(${endTimestamp + 900})) AS indexed
        ),
        latest AS (
            SELECT raw_balance_str
            FROM solana.assets.balances
            WHERE mint = '${USCC[CHAIN.SOLANA]}'
                AND block_timestamp >= '${SOLANA_MINT_CREATED}'
                AND block_timestamp < TO_TIMESTAMP_NTZ(${endTimestamp})
            QUALIFY ROW_NUMBER() OVER (PARTITION BY token_account ORDER BY block_slot DESC, txn_index DESC) = 1
        )
        SELECT c.indexed, (SELECT COALESCE(SUM(raw_balance_str::NUMBER(38, 0)), 0)::VARCHAR FROM latest) AS supply_raw
        FROM checks c
    `);
    if (!rows[0]?.indexed)
        throw new Error(`superstate-uscc: Allium has not indexed Solana balances past ${new Date(endTimestamp * 1e3).toISOString()} yet`);
    return Number(rows[0].supply_raw);
}

const fetch = async (options: FetchOptions) => {
    const priceToday = await getPrices(options.toTimestamp)
    const priceYesterday = await getPrices(options.fromTimestamp)

    let totalSupply =
        options.chain === CHAIN.SOLANA
            ? await getSolanaSupply(options.endTimestamp)
            : await options.api.call({
                abi: "uint256:totalSupply",
                target: USCC[options.chain],
            });

    totalSupply /= 1e6;
    const rate = priceToday - priceYesterday;

    const dailyFees = options.createBalances();
    dailyFees.addUSDValue(totalSupply * rate > 0 ? totalSupply * rate : 0);

    const dailyRevenue = options.createBalances();
    const oneYear = 365 * 24 * 60 * 60;
    const timeFrame = options.toTimestamp - options.fromTimestamp;
    dailyRevenue.addUSDValue((totalSupply * priceToday * 0.0075 * timeFrame) / oneYear);
    dailyFees.add(dailyRevenue);

    return {
        dailyFees,
        dailyRevenue,
    };
};

const methodology = {
    Fees: "Total Yields from Bitwise USCC basis trading",
    Revenue: "0.75% Annual Management fee collected by Bitwise",
};

// daily: the Allium Solana balance scan takes minutes per run, and NAV comes from a once-a-day oracle print and
// negative prints are clamped to 0 per window, so hourly windows cannot net intra-day drops and overcount fees ~12% vs daily
const adapter: SimpleAdapter = {
    version: 1,
    methodology,
    fetch,
    chains: [CHAIN.ETHEREUM, CHAIN.PLUME, [CHAIN.SOLANA, { start: SOLANA_MINT_CREATED }]],
    start: "2024-08-05",
    dependencies: [Dependencies.ALLIUM],
};

export default adapter;
