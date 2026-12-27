import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { queryDuneSql } from "../../helpers/dune";
import { getDateString } from "../../helpers/utils";
import fetchURL, { fetchURLAutoHandleRateLimit } from "../../utils/fetchURL";

const KALSHI_API = 'https://external-api.kalshi.com/trade-api/v2';
const USD_IN_CENTI_CENTS = 100 * 100;
const ONE_YEAR_IN_SECONDS = 365 * 24 * 60 * 60;
const PUBLICATION_DELAY = 12 * 60 * 60; // same as dexs/kalshi.ts, both read the daily report

// fee = rate * series multiplier * contracts * price * (1 - price), https://kalshi.com/docs/kalshi-fee-schedule.pdf
const TAKER_RATE = 0.07;
const MAKER_RATES: Record<string, number> = {
    quadratic: 0,
    quadratic_with_maker_fees: 0.0175,
    quadratic_with_combo_maker_fees: 0.035,
};

interface FeeTerms {
    fee_type: string;
    fee_multiplier: number;
}

const STANDARD_TERMS: FeeTerms = { fee_type: 'quadratic', fee_multiplier: 1 };
const INDEX_TERMS: FeeTerms = { fee_type: 'quadratic', fee_multiplier: 0.5 }; // S&P 500 and Nasdaq-100 until 2026-07-03

// Fee terms of each series on the given date
const fetchFeeTerms = async (date: string) => {
    const { series } = await fetchURL(`${KALSHI_API}/series`);
    const { series_fee_change_arr } = await fetchURL(`${KALSHI_API}/series/fee_changes?show_historical=true`);
    const changes = series_fee_change_arr
        .filter((change: any) => change.scheduled_ts <= new Date().toISOString()) // announced changes are listed too
        .sort((a: any, b: any) => a.scheduled_ts.localeCompare(b.scheduled_ts));

    // /series only has today's terms: a series with changes starts from its first terms and takes every change up to the date
    const terms = new Map<string, FeeTerms>(series.map((s: any) => [s.ticker, s]));
    for (const { series_ticker } of changes) {
        terms.set(series_ticker, /^KX(INX|NASDAQ100)/.test(series_ticker) ? INDEX_TERMS : STANDARD_TERMS);
    }
    for (const change of changes) {
        if (change.scheduled_ts.slice(0, 10) <= date) terms.set(change.series_ticker, change);
    }

    return terms;
}

const fetchTradingFees = async (options: FetchOptions) => {
    // price is in cents
    const tradesQuery = `
        SELECT
            report_ticker,
            SUM(contracts_traded * price * (100 - price)) / 1e4 AS fee_base
        FROM
            kalshi.trade_report
        WHERE
            date = '${options.dateString}'
        GROUP BY
            report_ticker
    `;
    const trades: { report_ticker: string, fee_base: number }[] = await queryDuneSql(options, tradesQuery, { extraUIDKey: 'trades' });
    if (!trades.length) throw new Error(`no rows in kalshi.trade_report on dune for ${options.dateString} yet`);

    const feeTerms = await fetchFeeTerms(options.dateString);
    let takerFees = 0;
    let makerFees = 0;

    for (const { report_ticker, fee_base } of trades) {
        const { fee_type, fee_multiplier } = feeTerms.get(report_ticker) ?? STANDARD_TERMS;
        if (!(fee_type in MAKER_RATES)) throw new Error(`Unknown fee type for series ${report_ticker}: ${fee_type}`);
        takerFees += Number(fee_base) * fee_multiplier * TAKER_RATE;
        makerFees += Number(fee_base) * fee_multiplier * MAKER_RATES[fee_type];
    }

    return {
        takerFees,
        makerFees,
    }
}

const fetchIncentives = async (options: FetchOptions) => {
    const limit = 10_000;
    let cursor = null;
    let liquidityIncentives = 0;
    let volumeIncentives = 0;

    const getIncentiveForCurrentPeriod = (start_date: string, end_date: string, period_reward: number) => {
        const periodStart = new Date(start_date).getTime() / 1000;
        const periodEnd = new Date(end_date).getTime() / 1000;

        const totalDuration = periodEnd - periodStart;
        if (totalDuration <= 0) return 0;

        const rewardPerSecond = period_reward / totalDuration;

        const from = Math.max(options.fromTimestamp, periodStart);
        const to = Math.min(options.toTimestamp, periodEnd);

        const elapsed = Math.max(0, to - from);
        return elapsed * rewardPerSecond;
    }

    do {
        const apiResponse = await fetchURLAutoHandleRateLimit(`${KALSHI_API}/incentive_programs?limit=${limit}${cursor ? `&cursor=${cursor}` : ''}`);
        const incentivePrograms = apiResponse.incentive_programs;
        cursor = apiResponse.next_cursor;

        for (const incentiveProgram of incentivePrograms) {
            const { start_date, end_date, incentive_type, period_reward } = incentiveProgram;
            const incentiveForCurrentPeriodInCentiCents = getIncentiveForCurrentPeriod(start_date, end_date, period_reward);
            const incentiveForCurrentPeriodInUSD = incentiveForCurrentPeriodInCentiCents / USD_IN_CENTI_CENTS;
            if (incentive_type === 'liquidity') {
                liquidityIncentives += incentiveForCurrentPeriodInUSD;
            } else if (incentive_type === 'volume') {
                volumeIncentives += incentiveForCurrentPeriodInUSD;
            }
            else {
                throw new Error(`Unknown incentive type: ${incentive_type}`);
            }
        }
    }
    while (cursor);

    return {
        liquidityIncentives,
        volumeIncentives,
    }
}

const fetchHoldingInterestsPaid = async (options: FetchOptions) => {
    const previousDayString = getDateString(options.startOfDay - 24 * 60 * 60);

    // https://help.kalshi.com/en/articles/13823847-apy-on-kalshi, the last two rates start the day after the page was edited
    const getAnnualInterestRate = () => {
        if (previousDayString <= '2025-08-13')
            return 4.05
        else if (previousDayString <= '2025-10-01')
            return 4
        else if (previousDayString <= '2026-03-01')
            return 3.75
        else if (previousDayString <= '2026-10-15')
            return 3.25
        else if (previousDayString <= '2026-12-21')
            return 3.5
        else return 3.65
    }

    const openInterestQuery = `
        SELECT 
            SUM(CASE WHEN status = 'active' THEN open_interest ELSE 0 END) AS open_interest
        FROM 
            kalshi.market_report
        WHERE 
            date = '${previousDayString}'
    `;
    const [report] = await queryDuneSql(options, openInterestQuery, { extraUIDKey: 'open-interest' });
    if (report?.open_interest == null) throw new Error(`no rows in kalshi.market_report on dune for ${previousDayString} yet`);

    return Number(report.open_interest) * getAnnualInterestRate() / 100 * (options.toTimestamp - options.fromTimestamp) / ONE_YEAR_IN_SECONDS;
}

async function fetch(options: FetchOptions) {
    const dailyFees = options.createBalances();
    const dailyRevenue = options.createBalances();
    const dailySupplySideRevenue = options.createBalances();

    if (options.endTimestamp > Date.now() / 1e3 - PUBLICATION_DELAY)
        throw new Error(`kalshi report for ${options.dateString} is not published yet`);

    const { takerFees, makerFees } = await fetchTradingFees(options);
    dailyFees.addUSDValue(takerFees, "Taker Fees");
    dailyFees.addUSDValue(makerFees, "Maker Fees");

    const { liquidityIncentives, volumeIncentives } = await fetchIncentives(options);
    dailySupplySideRevenue.addUSDValue(liquidityIncentives, "Liquidity Incentives");
    dailySupplySideRevenue.addUSDValue(volumeIncentives, "Volume Incentives");

    const holdingInterestDistributed = await fetchHoldingInterestsPaid(options);
    dailySupplySideRevenue.addUSDValue(holdingInterestDistributed, "Interest paid on open positions");

    const revenue = takerFees + makerFees - liquidityIncentives - volumeIncentives - holdingInterestDistributed;
    dailyRevenue.addUSDValue(revenue, "Trading Fees to protocol");

    return {
        dailyFees,
        dailyRevenue,
        dailyProtocolRevenue: dailyRevenue,
        dailySupplySideRevenue,
    }
}

const methodology = {
    Fees: "Taker and maker fees, computed from every trade in Kalshi's daily report with the fee terms of its series on that day. Rounding fees are not included",
    Revenue: "Fees retained by the platform after distributing incentives and interest to traders",
    ProtocolRevenue: "Fees retained by the platform after distributing incentives and interest to traders",
    SupplySideRevenue: "Incentives and interest paid to traders. Maker fee rebates to market makers are not public and not included"
}

const breakdownMethodology = {
    Fees: {
        "Taker Fees": "Fees paid by takers",
        "Maker Fees": "Fees paid by makers",
    },
    Revenue: {
        "Trading Fees to protocol": "Fees retained by the platform after distributing incentives and interest to traders",
    },
    ProtocolRevenue: {
        "Trading Fees to protocol": "Fees retained by the platform after distributing incentives and interest to traders",
    },
    SupplySideRevenue: {
        "Liquidity Incentives": "Incentives paid to traders for providing liquidity",
        "Volume Incentives": "Incentives paid to traders for trading volume",
        "Interest paid on open positions": "Interest paid to traders for holding open positions",
    }
}

const adapter: SimpleAdapter = {
    version: 1,
    fetch,
    chains: [CHAIN.OFF_CHAIN],
    methodology,
    allowNegativeValue: true, // interest and incentives are paid whatever the day's trading fees are
    dependencies: [Dependencies.DUNE],
    isExpensiveAdapter: true,
    breakdownMethodology,
    start: '2026-01-01', // the fee terms of some series are not known before
}

export default adapter;