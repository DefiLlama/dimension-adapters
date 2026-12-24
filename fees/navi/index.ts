import {
    Adapter,
    FetchOptions,
    FetchResultFees,
} from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import fetchURL from "../../utils/fetchURL";

const naviApiURL = 'https://open-api.naviprotocol.io/api/internal/defillama/fee';

interface DailyStats {
    fromTimestamp: number,
    toTimestamp: number,
    borrowInterestRevenue: number,
    borrowInterestFee: number,
    borrowRevenue: number,
    flashLoanRevenue: number,
    liquidationRevenue: number,
    naviDailyRevenue: number,
}

const methodology = {
    Fees: 'Interest and fees paid by borrowers',
    Revenue: 'Interest and borrow fees earned by NAVI',
    ProtocolRevenue: 'Interest and borrow fees earned by NAVI',
    SupplySideRevenue: 'The Portion of interest earned by lenders'
}

// the API floors fromTimestamp to the UTC day; server v1 runs pass startTimestamp = (D-1) 23:59:59, so key off startOfDay
const fetchNAVIStats = async ({ startOfDay, createBalances, api }: FetchOptions): Promise<FetchResultFees> => {
    const url = `${naviApiURL}?fromTimestamp=${startOfDay}&cf_pass=b35f13a110a4`
    const stats: DailyStats = (await fetchURL(url)).data;

    const dailyRevenue = createBalances();
    const dailySupplySideRevenue = createBalances();

    dailyRevenue.addUSDValue(stats.borrowInterestRevenue, METRIC.BORROW_INTEREST);
    dailyRevenue.addUSDValue(stats.borrowRevenue, 'Borrow Fees');
    dailyRevenue.addUSDValue(stats.flashLoanRevenue, METRIC.FLASHLOAN_FEES);
    dailyRevenue.addUSDValue(stats.liquidationRevenue, METRIC.LIQUIDATION_FEES);

    const result: FetchResultFees = {
        dailyRevenue,
        dailyProtocolRevenue: dailyRevenue,
    };

    // the endpoint intermittently reports borrowInterestFee 0 while borrowInterestRevenue is still
    // accrued (2026-12-16, 2026-12-19..2026-12-23): gross borrow interest and the lenders' share
    // cannot be derived without it, and subtracting the protocol share throws `value is negative`,
    // which drops the day's storeable revenue too. Publish only the revenue metrics until restored.
    if (stats.borrowInterestFee >= stats.borrowInterestRevenue) {
        const dailyFees = createBalances();
        dailyFees.addUSDValue(stats.borrowInterestFee, METRIC.BORROW_INTEREST);
        dailyFees.addUSDValue(stats.borrowRevenue, 'Borrow Fees');
        dailyFees.addUSDValue(stats.flashLoanRevenue, METRIC.FLASHLOAN_FEES);
        dailyFees.addUSDValue(stats.liquidationRevenue, METRIC.LIQUIDATION_FEES);
        dailySupplySideRevenue.addUSDValue(stats.borrowInterestFee - stats.borrowInterestRevenue, METRIC.BORROW_INTEREST);

        result.dailyFees = dailyFees;
        result.dailySupplySideRevenue = dailySupplySideRevenue;
    } else {
        api.log(`borrowInterestFee ${stats.borrowInterestFee} is below borrowInterestRevenue ${stats.borrowInterestRevenue}; publishing revenue metrics only`)
    }

    return result;
};

const adapter: Adapter = {
    version: 1, // API returns whole days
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
