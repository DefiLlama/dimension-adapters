import ADDRESSES from "../../helpers/coreAssets.json";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { readAddressFromSlice } from "../../helpers/ton";
import { runGetMethodAtSeqno } from "../../helpers/tonLst";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";

// Source: https://app.affluent.org/api/pool
const POOLS = [
    "EQCrEHHG4Ff8TD3PzuH5tFSwHBD3zxeXaosz48jGLebwiiNx", // Basic
    "EQBCXQp2sSTJhvnV6DlBqhTsdNMZc_tJcXQJ5XjoWiy-OAge", // Advanced
    "EQAYJdU9JFRcKAwMZv3MqD0QVjBEMGO_4mgwOJtTBOHR22ec", // Storm USDT
    "EQCOA3gN3Dk-ml66zux_vuia7mTIBTENKxtomD6TDgnFZXoH", // Storm Advanced
    "EQA3m4H3vTUOeXGW-o6AEyZxv6i79tR-i1f4XiW588HJoqND", // Storm TON
    "EQBQMDjWVLeX0vAUNDTRL-aA665EItLzSvONywKDHXJRCuxB", // Lending Vault
    "EQCNgBmHVBRWpMeZE7E92RM-Gecnv88LJaXAlmqn4WAfJIA9", // Tradoor Advanced
    "EQA9iTdgsPxvk08idCXQoefGqJGLTDQFy4W34AtEj7Z_25iT", // Ethena
];

const BAD_DEBT_POOLS = [
    {
        pool: "EQBQMDjWVLeX0vAUNDTRL-aA665EItLzSvONywKDHXJRCuxB",
        from: "2026-10-22",
        reason: "Debt is backed by vault shares minted without deposits in the October 2026 exploit",
    },
];

// Native TON as it appears in the pools
const POOL_NATIVE_TON = "EQDIKEz2BYLnTRWo5W5a6moZ9PXNtyOVOFF7noi8Ufv3axz_";

// get_pool_data stack: item 13 is the asset list, fields below are positions inside each asset
const ASSET_LIST = 13;
const ASSET_FIELDS = { lastUpdate: 0, ratePerSecond: 1, borrowed: 5, borrowShares: 7, address: 15 };
const RATE_PRECISION = 1e36;

type BorrowState = Record<string, { debtPerShare: number; borrowShares: number }>;

async function getBorrowState(pool: string, seqno: number, timestamp: number): Promise<BorrowState> {
    const { result } = await runGetMethodAtSeqno({ address: pool, method: "get_pool_data", stack: [], seqno });
    const state: BorrowState = {};

    for (const { tuple } of result.stack[ASSET_LIST][1].elements) {
        const readNumber = (field: number) => Number(tuple.elements[field].number.number);
        const borrowShares = readNumber(ASSET_FIELDS.borrowShares);
        if (!borrowShares) continue;

        const borrowed = readNumber(ASSET_FIELDS.borrowed);
        const secondsSinceUpdate = timestamp - readNumber(ASSET_FIELDS.lastUpdate);
        const pendingInterest = borrowed * readNumber(ASSET_FIELDS.ratePerSecond) * secondsSinceUpdate / RATE_PRECISION;
        const asset = readAddressFromSlice(tuple.elements[ASSET_FIELDS.address].slice.bytes);
        state[asset] = { debtPerShare: (borrowed + pendingInterest) / borrowShares, borrowShares };
    }
    return state;
}

const fetch = async (options: FetchOptions) => {
    const dailyFees = options.createBalances();
    const [fromBlock, toBlock] = await Promise.all([options.getFromBlock(), options.getToBlock()]);

    const activePools = POOLS.filter(pool =>
        !BAD_DEBT_POOLS.some(badDebt => badDebt.pool === pool && options.dateString >= badDebt.from));

    await Promise.all(activePools.map(async (pool) => {
        const [start, end] = await Promise.all([
            getBorrowState(pool, fromBlock, options.startTimestamp),
            getBorrowState(pool, toBlock, options.endTimestamp),
        ]);

        for (const asset of Object.keys(end)) {
            if (!start[asset]) continue;
            const averageShares = (start[asset].borrowShares + end[asset].borrowShares) / 2;
            const interest = (end[asset].debtPerShare - start[asset].debtPerShare) * averageShares;
            dailyFees.add(asset === POOL_NATIVE_TON ? ADDRESSES.ton.TON : asset, interest, METRIC.BORROW_INTEREST);
        }
    }));

    return {
        dailyFees,
        dailyRevenue: 0, // protocolFeeRate is 0 in every pool
        dailyProtocolRevenue: 0,
        dailySupplySideRevenue: dailyFees,
    };
};

const methodology = {
    Fees: "Interest paid by borrowers in the Affluent lending pools. Until 2026-08-26 fees also included strategy vault yield and liquidation fees reported by the Affluent API.",
    SupplySideRevenue: "All borrow interest goes to lenders.",
    Revenue: "Affluent takes no share of the borrow interest.",
    ProtocolRevenue: "Affluent takes no share of the borrow interest.",
};

const breakdownMethodology = {
    Fees: {
        [METRIC.BORROW_INTEREST]: "Interest accrued on loans in the lending pools, excluding pools left with bad debt",
    },
    SupplySideRevenue: {
        [METRIC.BORROW_INTEREST]: "Borrow interest distributed to lenders",
    },
};

const adapter: SimpleAdapter = {
    version: 2,
    pullHourly: true,
    fetch,
    start: "2025-01-20",
    methodology,
    breakdownMethodology,
    chains: [CHAIN.TON],
};

export default adapter;
