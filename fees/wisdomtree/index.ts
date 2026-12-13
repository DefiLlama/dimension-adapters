import { FetchOptions, FetchResult, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { httpGet } from "../../utils/fetchURL";
import { METRIC } from "../../helpers/metrics";

interface FundData {
    expenseRatio: number,
    nav?: number,
    type: 'yield' | 'equity' | 'crypto',
    aum?: number,
    assetClass: 'mutualfunds' | 'etf',
    netYield?: number,
}

//https://www.wisdomtreeconnect.com/digital-funds
//ignore below 2M AUM as it has minimal impact and tradfi data is expensive and can get rate limited

const offChainData: Map<string, FundData> = new Map([
    ["WTGXX", { expenseRatio: 0.25, nav: 1, type: "yield", assetClass: "mutualfunds" }],
    ["SPXUX", { expenseRatio: 0.05, type: "equity", assetClass: "mutualfunds" }],
    ["TECHX", { expenseRatio: 0.1, type: "equity", assetClass: "mutualfunds" }],
    ["BTCW", { expenseRatio: 0.25, type: "crypto", assetClass: "etf" }]
]);

const onchainData: Record<string, Record<string, string>> = {
    [CHAIN.STELLAR]: {
        "WTGX-GDMBNMFJ3TRFLASJ6UGETFME3PJPNKPU24C7KFDBEBPQFG2CI6UC3JG6": "WTGXX",
        "SPXU-GDJBVX3QA5HJPBSAU5VIX2W6MC37NU4UFXPKEGK42SJCYN6AEQ4Z6COM": "SPXUX",
        "TECH-GDSAW27GPR7EWKPTFDPGN2WWZYUHBFKVDBLOUUEKSNKHID4ZWUVOBF5R": "TECHX",
    },
    [CHAIN.ETHEREUM]: {
        "0x1feCF3d9d4Fee7f2c02917A66028a48C6706c179": "WTGXX",
    },
    [CHAIN.ARBITRUM]: {
        "0xFEb26F0943C3885B2CB85A9F933975356c81C33d": "WTGXX",
    },
    [CHAIN.PLUME]: {
        "0xCF7a8813bD3bdAF70A9f46d310Ce1EE8D80a4F5a": "WTGXX"
    }
}

const NASDAQ_API_URL = "https://api.nasdaq.com/api/quote";
//Stellar Expert started answering 402 Payment Required on every path in November 2026. Horizon serves the
//same supply without a key, split into trustline balances by authorization state, claimable balances,
//liquidity pools and Soroban contracts. Its amounts are decimal strings, not stroops.
const STELLAR_HORIZON_ASSETS_URL = "https://horizon.stellar.org/assets"
//Pyth's Hermes endpoint started requiring an API key on 2026-08-26 and now answers 401, which took
//this adapter down with it. The rate it served is the US 1 month T-bill yield, which the Treasury
//publishes itself without a key, in percent, in the daily yield curve.
const TREASURY_YIELD_CURVE_URL = (year: number) => `https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/${year}/all?type=daily_treasury_yield_curve&field_tdr_date_value=${year}&page&_format=csv`;
const headers = {
    "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/90.0.4430.212 Safari/537.36"
};

//Rows are newest first, dated MM/DD/YYYY, and the Treasury only publishes on business days, so the
//rate of a day is the first row dated on or before it. The previous year is the fallback for the
//first days of January, before that year's first business day.
async function get1MonthTBillYield(dateString: string): Promise<number> {
    const year = Number(dateString.slice(0, 4));
    for (const y of [year, year - 1]) {
        const csv = await httpGet(TREASURY_YIELD_CURVE_URL(y), { headers, responseType: "text" });
        const rows = String(csv).split("\n").filter(row => row.trim());
        if (rows.length < 2) continue;
        const column = rows[0].split(",").map(name => name.trim().replace(/"/g, "")).indexOf("1 Mo");
        if (column < 0) continue;
        const row = rows.slice(1).map(row => row.split(",")).find(([date]) => {
            const [month, day, rowYear] = date.split("/");
            return `${rowYear}-${month}-${day}` <= dateString;
        });
        if (!row) continue;
        const yieldPercent = Number(row[column]);
        if (!row[column] || !Number.isFinite(yieldPercent)) break;
        return yieldPercent;
    }
    throw new Error("Could not read the 1 month yield from the treasury daily yield curve");
}

async function prefetch(options: FetchOptions): Promise<any> {
    for (const [fund, fundDetails] of offChainData) {
        //For backfilling , the day before which adapter was created
        if (options.startOfDay <= 1765218600) {
            const fetchHistoricNav = async (ticker: string, assetClass: string) => {
                const result = await httpGet(`${NASDAQ_API_URL}/${ticker}/historical?assetclass=${assetClass}&fromdate=${options.dateString}&limit=1`, { headers });
                if (!result || !result.data.tradesTable.rows || result.data.tradesTable.rows.length !== 1) {
                    throw new Error("Fetching nasdaq historic data failed");
                }
                return +result.data.tradesTable.rows[0].close;
            }
            switch (fund) {
                case "WTGXX":
                    //fund started on 7th Nov 2023, so we assume 0 yield before
                    if (options.startOfDay < 1699315200) {
                        fundDetails.netYield = 0;
                        fundDetails.expenseRatio = 0;
                    }
                    else {
                        //Money market yields are almost equivalent to tbill yields, so the past days use the same rate as the live ones
                        fundDetails.netYield = await get1MonthTBillYield(options.dateString);
                    }
                    break;
                case "SPXUX":
                    const spxUXLatestNav = await fetchHistoricNav(fund, fundDetails.assetClass);
                    fundDetails.nav = spxUXLatestNav;
                    break;
                case "TECHX":
                    const techxLatestNav = await fetchHistoricNav(fund, fundDetails.assetClass);
                    fundDetails.nav = techxLatestNav;
                    break;
                case "BTCW":
                    //fund started on 11th Jan 2024, so we assume 0 aum and expense before
                    if (options.startOfDay < 1704931200) {
                        fundDetails.expenseRatio = 0;
                        fundDetails.aum = 0;
                    }
                    else {
                        const btcwLatestNav = await fetchHistoricNav(fund, fundDetails.assetClass);
                        const outstandingShares = 1_500_000;
                        fundDetails.aum = btcwLatestNav * outstandingShares;
                    }
                    break;
                default:
                    fundDetails.nav = 0;
                    fundDetails.expenseRatio = 0;
                    fundDetails.aum = 0;
                    break;
            }
        }
        else {
            if (!fundDetails.nav && fundDetails.type !== "crypto") {
                const result = await httpGet(`${NASDAQ_API_URL}/${fund}/info?assetclass=${fundDetails.assetClass}`, { headers });
                fundDetails.nav = +(result.data.primaryData.lastSalePrice.slice(1));
            }
            if (fundDetails.type === "yield") {
                //Money market yeilds are almost equivalent to tbill yields
                fundDetails.netYield = await get1MonthTBillYield(options.dateString);
            }

            if (fundDetails.type === "crypto") {
                const result = await httpGet(`${NASDAQ_API_URL}/${fund}/summary?assetclass=${fundDetails.assetClass}`, { headers });
                fundDetails.aum = + (result.data.summaryData.MarketCap.value.replaceAll(',', ''));
            }
        }
    }
}

async function fetch(options: FetchOptions): Promise<FetchResult> {
    const durationWrtYear = (options.toTimestamp - options.fromTimestamp) / (365 * 24 * 60 * 60);

    const calculateReturnsOrExpenseForPeriod = (aum: number = 0, annualYieldOrExpense: number = 0) => aum * annualYieldOrExpense * durationWrtYear / 100;

    const dailyFees = options.createBalances();
    const dailyRevenue = options.createBalances();
    const dailySupplySideRevenue = options.createBalances();

    const calculateFeeAndRevenue = (aum: number, fundDetail: FundData) => {
        if (fundDetail.netYield) {
            const returns = calculateReturnsOrExpenseForPeriod(aum, fundDetail.netYield - fundDetail.expenseRatio)
            dailyFees.addUSDValue(returns, METRIC.ASSETS_YIELDS)
            dailySupplySideRevenue.addUSDValue(returns, METRIC.ASSETS_YIELDS);
        }
        const managementFees = calculateReturnsOrExpenseForPeriod(aum, fundDetail.expenseRatio);
        dailyFees.addUSDValue(managementFees, METRIC.MANAGEMENT_FEES);
        dailyRevenue.addUSDValue(managementFees, METRIC.MANAGEMENT_FEES);
    }

    if (options.chain === CHAIN.STELLAR) {
        for (const fundAddress of Object.keys(onchainData.stellar)) {
            const fundDetail = offChainData.get(onchainData.stellar[fundAddress]);
            if (!fundDetail) continue;

            const [assetCode, assetIssuer] = fundAddress.split("-");
            const assetData = (await httpGet(`${STELLAR_HORIZON_ASSETS_URL}?asset_code=${assetCode}&asset_issuer=${assetIssuer}`, { headers }))._embedded.records[0];
            if (!assetData) throw new Error(`Horizon has no asset ${fundAddress}`);
            const supply = Object.values(assetData.balances).reduce((sum: number, balance) => sum + Number(balance), 0)
                + Number(assetData.claimable_balances_amount) + Number(assetData.liquidity_pools_amount) + Number(assetData.contracts_amount);
            const aum = (fundDetail.nav || 0) * supply;
            calculateFeeAndRevenue(aum, fundDetail);
        }
    }
    else if (options.chain === CHAIN.OFF_CHAIN) {
        [...offChainData.values()].filter(fundDetail => fundDetail.type === "crypto").forEach(fundDetail => {
            calculateFeeAndRevenue(fundDetail.aum!, fundDetail);
        });
    }
    else {
        const fundAddresses = Object.keys(onchainData[options.chain]);
        const totalSupplyArray = await options.api.multiCall({
            calls: fundAddresses,
            abi: 'uint256:totalSupply'
        });

        for (const [i, totalSupply] of totalSupplyArray.entries()) {
            const fundDetail = offChainData.get(onchainData[options.chain][fundAddresses[i]]);
            if (!fundDetail) continue;

            const aum = totalSupply / 1e18 * fundDetail.nav!;
            calculateFeeAndRevenue(aum, fundDetail)
        }
    }
    return {
        dailyFees,
        dailyRevenue,
        dailySupplySideRevenue,
        dailyProtocolRevenue: dailyRevenue
    }
};

const methodology = {
    Fees: 'Includes yields of Fixed income/Money market funds and management fees of all funds',
    Revenue: 'Management fees of all funds',
    SupplySideRevenue: 'Yields of fixed income/Money market funds received by users',
    ProtocolRevenue: 'All the revenue goes to protocol'
};

const adapter: SimpleAdapter = {
    prefetch,
    fetch,
    adapter: {
        [CHAIN.ARBITRUM]: { start: '2025-01-28' }, [CHAIN.ETHEREUM]: { start: '2024-09-14' },
        [CHAIN.OFF_CHAIN]: { start: '2024-01-11' }, [CHAIN.PLUME]: { start: '2025-10-21' }, [CHAIN.STELLAR]: { start: '2023-01-19' }
    },
    runAtCurrTime: true,
    methodology
}

export default adapter;