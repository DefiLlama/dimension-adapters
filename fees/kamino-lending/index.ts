import { Adapter, FetchOptions, FetchV2 } from "../../adapters/types";
import fetchURL from "../../utils/fetchURL";
import PromisePool from "@supercharge/promise-pool";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";

// Define the URL of the endpoint
const AllezLabsKaminoFeeEndpoint = 'https://allez-xyz--kamino-fees-api-get-fees-lifetime-kamino.modal.run';
// The lifetime feed above stops at 2026-12-18. Allez's Kamino lend API serves the same fees and revenue
// hourly per lending market and is kept current: https://docs.allez.xyz/api/kamino/lend/fees-and-revenue/
const ALLEZ_KAMINO_LEND_API = 'https://api.allez.xyz/v1/kamino/lend';
const ORIGINATION_FEES = 'Origination Fees';

async function fetchDailyRecordFromLendApi(startTimestamp: number, endTimestamp: number, dateString: string) {
    const marketsRes: any = await fetchURL(`${ALLEZ_KAMINO_LEND_API}/info/markets`);
    const markets: string[] = Array.from(new Set<string>(
        (marketsRes?.data ?? []).map((row: any) => row.lending_market).filter(Boolean)
    ));
    if (!markets.length) throw new Error(`No Kamino lending markets returned by Allez API for ${dateString}`);

    const { results, errors } = await PromisePool.withConcurrency(10)
        .for(markets)
        .process(async (market: string) => {
            const url = `${ALLEZ_KAMINO_LEND_API}/fees-and-revenue/markets/${market}/hourly?start_timestamp=${startTimestamp}&end_timestamp=${endTimestamp}`;
            const res: any = await fetchURL(url);
            if (!Array.isArray(res?.data)) throw new Error(`No hourly fees returned for Kamino lending market ${market}`);
            return res.data;
        });

    if (errors.length) throw errors[0].raw ?? errors[0];

    const totals = {
        KlendInterestFeesUSD: 0,
        KlendInterestRevenueUSD: 0,
        KlendLiquidationFeesUSD: 0,
        KlendLiquidationRevenueUSD: 0,
        KlendOriginationFeesUSD: 0,
    };
    let hourlyRows = 0;

    for (const rows of results) {
        for (const row of rows) {
            const timestamp = Number(row.timestamp);
            // the endpoint also returns the boundary hour at endTimestamp, so keep only [startTimestamp, endTimestamp)
            if (timestamp < startTimestamp || timestamp >= endTimestamp) continue;
            hourlyRows += 1;
            totals.KlendInterestFeesUSD += Number(row.interest_generated_usd_f ?? 0);
            totals.KlendInterestRevenueUSD += Number(row.protocol_interest_revenue_usd_f ?? 0);
            totals.KlendLiquidationFeesUSD += Number(row.liquidation_fees_usd_f ?? 0);
            totals.KlendLiquidationRevenueUSD += Number(row.protocol_liquidation_fees_usd_f ?? 0);
            totals.KlendOriginationFeesUSD += Number(row.origination_fee_usd_f ?? 0);
        }
    }

    if (!hourlyRows) throw new Error(`No record found for date: ${dateString}`);

    return totals;
}

// Function to make the GET request
const fetch: FetchV2 = async (options: FetchOptions) => {
    const historicalFeesRes = await fetchURL(AllezLabsKaminoFeeEndpoint)
    const historicalRows: any[] = historicalFeesRes?.['data']
    if (!Array.isArray(historicalRows) || !historicalRows.length) throw new Error('No rows returned by Allez lifetime Kamino fees feed');
    const lastHistoricalDay = historicalRows.reduce((max: string, row: any) => row.day > max ? row.day : max, '')
    // only fall back to the lend API for days newer than the lifetime feed's last day, so past days keep their
    // lifetime-feed values
    const record = historicalRows.find((row: any) => row.day === options.dateString)
        ?? (options.dateString > lastHistoricalDay
            ? await fetchDailyRecordFromLendApi(options.startTimestamp, options.endTimestamp, options.dateString)
            : undefined)

    if (!record)
        throw new Error(`No record found for date: ${options.dateString}`);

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
