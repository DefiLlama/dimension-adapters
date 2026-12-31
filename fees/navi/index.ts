import * as sdk from "@defillama/sdk";
import { Adapter, FetchOptions } from "../../adapters/types";
import ADDRESSES from "../../helpers/coreAssets.json";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { getCheckpointBeforeWindow, graphqlCall } from "../../helpers/sui";
import fetchURL from "../../utils/fetchURL";

const NAVI_API = 'https://open-api.naviprotocol.io/api';
const SUI_COIN_TYPE = '0000000000000000000000000000000000000000000000000000000000000002::sui::SUI';
const RAY = 1e27;
// NAVI stores every reserve balance with 9 decimals, whatever the coin uses
const RESERVE_DECIMALS = 9;
const ONE_DAY = 24 * 60 * 60;

interface DailyStats {
    borrowRevenue: number,
    flashLoanRevenue: number,
    liquidationRevenue: number,
}

interface Reserve {
    coin_type: string,
    current_borrow_index: string,
    borrow_balance: { total_supply: string },
    borrow_rate_factors: { reserve_factor: string },
}

const methodology = {
    Fees: 'Interest paid by borrowers on every NAVI lending market, plus borrow, flash loan and liquidation fees.',
    Revenue: "NAVI's share of borrow interest, set per asset by its reserve factor, plus all borrow, flash loan and liquidation fees.",
    ProtocolRevenue: "NAVI's share of borrow interest, set per asset by its reserve factor, plus all borrow, flash loan and liquidation fees.",
    SupplySideRevenue: "Borrow interest paid to lenders after NAVI's share.",
}

async function getObjects(addresses: string[], atCheckpoint?: number): Promise<any[]> {
    const objects: any[] = [];
    for (const chunk of sdk.util.sliceIntoChunks(addresses, 20)) {
        const { multiGetObjects } = await graphqlCall(`query ($keys: [ObjectKey!]!) {
            multiGetObjects(keys: $keys) { asMoveObject { contents { json } } }
        }`, { keys: chunk.map((address: string) => ({ address, atCheckpoint })) });
        objects.push(...multiGetObjects.map((object: any) => object?.asMoveObject.contents.json));
    }
    return objects;
}

async function getReserveIds(): Promise<string[]> {
    const { data: { markets } } = await fetchURL(`${NAVI_API}/navi/markets?env=prod`);
    const configs = await Promise.all(markets.map(({ key }: { key: string }) => fetchURL(`${NAVI_API}/navi/config?env=prod&market=${key}`)));
    const storages = await getObjects(configs.map(({ data }) => data.storage));

    const reserveIds: string[] = [];
    for (const { reserves } of storages) {
        const { address } = await graphqlCall(`query ($table: SuiAddress!) {
            address(address: $table) { dynamicFields(first: 50) { pageInfo { hasNextPage } nodes { address } } }
        }`, { table: reserves.id });
        if (address.dynamicFields.pageInfo.hasNextPage) throw new Error(`navi: more than 50 reserves in table ${reserves.id}`);
        reserveIds.push(...address.dynamicFields.nodes.map((node: { address: string }) => node.address));
    }
    return reserveIds;
}

async function getBorrowInterest(startOfDay: number) {
    const [from, to] = await Promise.all([getCheckpointBeforeWindow(startOfDay), getCheckpointBeforeWindow(startOfDay + ONE_DAY)]);
    const reserveIds = await getReserveIds();
    const reservesBefore = await getObjects(reserveIds, from.sequenceNumber);
    const reservesAfter = await getObjects(reserveIds, to.sequenceNumber);
    if (!reservesBefore.some(Boolean)) throw new Error(`navi: no reserves found at checkpoint ${from.sequenceNumber}`);

    const interests: { coinType: string, interest: number, protocolShare: number }[] = [];
    for (let i = 0; i < reserveIds.length; i++) {
        if (!reservesBefore[i]) continue; // reserve not created yet
        const before: Reserve = reservesBefore[i].value;
        const after: Reserve = reservesAfter[i].value;

        const averageScaledBorrow = (Number(before.borrow_balance.total_supply) + Number(after.borrow_balance.total_supply)) / 2;
        const indexGrowth = Number(BigInt(after.current_borrow_index) - BigInt(before.current_borrow_index)) / RAY;
        const interest = averageScaledBorrow * indexGrowth;
        if (interest === 0) continue;

        const { decimals } = await sdk.chains.sui.getCoinMetadata({ coinType: `0x${after.coin_type}` });
        interests.push({
            coinType: after.coin_type === SUI_COIN_TYPE ? ADDRESSES.sui.SUI : `0x${after.coin_type}`,
            interest: interest * 10 ** (decimals - RESERVE_DECIMALS),
            protocolShare: Number(after.borrow_rate_factors.reserve_factor) / RAY,
        });
    }
    return interests;
}

// the API floors fromTimestamp to the UTC day; server v1 runs pass startTimestamp = (D-1) 23:59:59, so key off startOfDay
const fetchNAVIStats = async ({ startOfDay, createBalances }: FetchOptions) => {
    const stats: DailyStats = (await fetchURL(`${NAVI_API}/internal/defillama/fee?fromTimestamp=${startOfDay}&cf_pass=b35f13a110a4`)).data;
    const borrowInterest = await getBorrowInterest(startOfDay);

    const dailyFees = createBalances();
    const dailyRevenue = createBalances();
    const dailySupplySideRevenue = createBalances();

    for (const { coinType, interest, protocolShare } of borrowInterest) {
        dailyFees.add(coinType, interest, METRIC.BORROW_INTEREST);
        dailyRevenue.add(coinType, interest * protocolShare, METRIC.BORROW_INTEREST);
        dailySupplySideRevenue.add(coinType, interest * (1 - protocolShare), METRIC.BORROW_INTEREST);
    }

    for (const balances of [dailyFees, dailyRevenue]) {
        balances.addUSDValue(stats.borrowRevenue, 'Borrow Fees');
        balances.addUSDValue(stats.flashLoanRevenue, METRIC.FLASHLOAN_FEES);
        balances.addUSDValue(stats.liquidationRevenue, METRIC.LIQUIDATION_FEES);
    }

    return {
        dailyFees,
        dailySupplySideRevenue,
        dailyRevenue,
        dailyProtocolRevenue: dailyRevenue.clone(),
    };
};

const adapter: Adapter = {
    version: 1, // the NAVI API returns whole days
    adapter: {
        [CHAIN.SUI]: {
            fetch: fetchNAVIStats,
            start: '2024-03-01',
        },
    },
    methodology,
    breakdownMethodology: {
        Fees: {
            [METRIC.BORROW_INTEREST]: 'Total interest accrued daily by borrowers',
            'Borrow Fees': 'Additional fees charged by NAVI on borrow positions',
            [METRIC.FLASHLOAN_FEES]: 'Fees paid by users executing flash loans',
            [METRIC.LIQUIDATION_FEES]: 'Penalty fees collected when undercollateralized positions are liquidated',
        },
        Revenue: {
            [METRIC.BORROW_INTEREST]: "NAVI protocol's share of the borrow interest paid by borrowers",
            'Borrow Fees': 'Borrow fees retained by the NAVI protocol',
            [METRIC.FLASHLOAN_FEES]: 'Flash loan fees retained by the NAVI protocol',
            [METRIC.LIQUIDATION_FEES]: 'Liquidation penalty fees retained by the NAVI protocol',
        },
        SupplySideRevenue: {
            [METRIC.BORROW_INTEREST]: 'Share of borrow interest distributed to liquidity providers who supply assets to lending pools',
        },
    },
};

export default adapter;
