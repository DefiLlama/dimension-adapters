import * as sdk from "@defillama/sdk";
import { Adapter, FetchOptions, FetchV2 } from "../../adapters/types";
import fetchURL from "../../utils/fetchURL";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";

// Define the URL of the endpoint
const AllezLabsKaminoFeeEndpoint = 'https://allez-xyz--kamino-fees-api-get-fees-lifetime-kamino.modal.run';
// Hourly fees per lending market: https://docs.allez.xyz/api/kamino/lend/fees-and-revenue/
const AllezLabsKaminoLendApi = 'https://api.allez.xyz/v1/kamino/lend';
const ORIGINATION_FEES = 'Origination Fees';

async function fetchRecordFromLendApi({ startOfDay, dateString }: FetchOptions) {
    const lastHour = startOfDay + 23 * 3600;
    const { data: markets } = await fetchURL(`${AllezLabsKaminoLendApi}/info/markets`);

    const hourlyFeesByMarket: any[][] = await sdk.util.runInPromisePool({
        items: markets,
        concurrency: 10,
        processor: async ({ lending_market }: any) =>
            (await fetchURL(`${AllezLabsKaminoLendApi}/fees-and-revenue/markets/${lending_market}/hourly?start_timestamp=${startOfDay}&end_timestamp=${lastHour}`)).data,
    });

    const activeMarkets = hourlyFeesByMarket.filter((rows) => rows.length);
    const isDayComplete = activeMarkets.length > 0 && activeMarkets.every((rows) => rows.some((row) => row.timestamp === lastHour));
    if (!isDayComplete) throw new Error(`Allez lend API has not published the full day yet: ${dateString}`);

    const hourlyFees = activeMarkets.flat();
    const sumBy = (getValue: (row: any) => number) => hourlyFees.reduce((sum, row) => sum + getValue(row), 0);

    return {
        KlendInterestFeesUSD: sumBy((row) => row.interest_generated_usd_f),
        // The API sometimes reports an hour's protocol share above the interest it comes from
        KlendInterestRevenueUSD: sumBy((row) => Math.min(row.protocol_interest_revenue_usd_f, row.interest_generated_usd_f)),
        KlendLiquidationFeesUSD: sumBy((row) => row.liquidation_fees_usd_f),
        KlendLiquidationRevenueUSD: sumBy((row) => row.protocol_liquidation_fees_usd_f),
        KlendOriginationFeesUSD: sumBy((row) => row.origination_fee_usd_f),
    };
}

// Function to make the GET request
const fetch: FetchV2 = async (options: FetchOptions) => {
    const historicalFeesRes = await fetchURL(AllezLabsKaminoFeeEndpoint)
    const record = historicalFeesRes['data'].find((row: any) => row.day === options.dateString)
        ?? await fetchRecordFromLendApi(options);

    const { KlendInterestFeesUSD, KlendInterestRevenueUSD, KlendLiquidationFeesUSD, KlendLiquidationRevenueUSD, KlendOriginationFeesUSD } = record;

    const dailyFees = options.createBalances();
    const dailyRevenue = options.createBalances();
    const dailySupplySideRevenue = options.createBalances();

    dailyFees.addUSDValue(KlendInterestFeesUSD, METRIC.BORROW_INTEREST)
    dailyRevenue.addUSDValue(KlendInterestRevenueUSD, METRIC.BORROW_INTEREST)
    dailySupplySideRevenue.addUSDValue(KlendInterestFeesUSD - KlendInterestRevenueUSD, METRIC.BORROW_INTEREST)

    dailyFees.addUSDValue(KlendLiquidationFeesUSD, METRIC.LIQUIDATION_FEES)
    dailyRevenue.addUSDValue(KlendLiquidationRevenueUSD, METRIC.LIQUIDATION_FEES)
    dailySupplySideRevenue.addUSDValue(KlendLiquidationFeesUSD - KlendLiquidationRevenueUSD, METRIC.LIQUIDATION_FEES)

    dailyFees.addUSDValue(KlendOriginationFeesUSD, ORIGINATION_FEES)
    dailyRevenue.addUSDValue(KlendOriginationFeesUSD, ORIGINATION_FEES)

    return {
        dailyFees,
        dailyRevenue,
        dailyProtocolRevenue: dailyRevenue,
        dailySupplySideRevenue,
    };
};

const methodology = {
    Fees: "Includes interest fees, liquidation fees and origination fees. All fees are aggregated by Allez Labs using the Kamino API",
    Revenue: "Includes interest spreads, part of liquidation fees and all the origination fees.",
    ProtocolRevenue: "All the revenue goes to the protocol",
    SupplySideRevenue: "Includes interests going to lenders and liquidation penalties going to liquidators"
}

const breakdownMethodology = {
    Fees: {
        [METRIC.BORROW_INTEREST]: "Interest fees paid by borrowers",
        [METRIC.LIQUIDATION_FEES]: "Liquidation fees paid by borrowers",
        [ORIGINATION_FEES]: "Origination fees paid by borrowers",
    },
    Revenue: {
        [METRIC.BORROW_INTEREST]: "Interest spreads going to the protocol",
        [METRIC.LIQUIDATION_FEES]: "Part of liquidation fees going to the protocol",
        [ORIGINATION_FEES]: "All the origination fees going to the protocol",
    },
    ProtocolRevenue: {
        [METRIC.BORROW_INTEREST]: "Interest spreads going to the protocol",
        [METRIC.LIQUIDATION_FEES]: "Part of liquidation fees going to the protocol",
        [ORIGINATION_FEES]: "All the origination fees going to the protocol",
    },
    SupplySideRevenue: {
        [METRIC.BORROW_INTEREST]: "Interests going to lenders",
        [METRIC.LIQUIDATION_FEES]: "Liquidation penalties going to liquidators",
    },
}

const adapter: Adapter = {
    version: 1,
    fetch,
    chains: [CHAIN.SOLANA],
    start: '2023-10-12',
    methodology,
    breakdownMethodology,
}
export default adapter;
