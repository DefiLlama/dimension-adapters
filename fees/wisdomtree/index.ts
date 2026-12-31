import { FetchOptions, FetchResult, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { httpGet } from "../../utils/fetchURL";
import { METRIC } from "../../helpers/metrics";
import { get1MonthTBillYield } from "../../helpers/treasuryYield";

interface FundData {
    expenseRatio: number,
    nav?: number,
    type: 'yield' | 'equity' | 'crypto',
    aum?: number,
    netYield?: number,
}

//https://www.wisdomtreeconnect.com/digital-funds
//ignore below 2M AUM as it has minimal impact and tradfi data is expensive and can get rate limited

const offChainData: Map<string, FundData> = new Map([
    ["WTGXX", { expenseRatio: 0.25, nav: 1, type: "yield" }],
    ["SPXUX", { expenseRatio: 0.05, type: "equity" }],
    ["TECHX", { expenseRatio: 0.1, type: "equity" }],
    ["BTCW", { expenseRatio: 0.25, type: "crypto" }]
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

const CNBC_QUOTE_URL = "https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol";
const ROBINHOOD_FUNDAMENTALS_URL = "https://api.robinhood.com/fundamentals";
//Stellar Expert started answering 402 Payment Required on every path in November 2026. Horizon serves the
//same supply without a key, split into trustline balances by authorization state, claimable balances,
//liquidity pools and Soroban contracts. Its amounts are decimal strings, not stroops.
const STELLAR_HORIZON_ASSETS_URL = "https://horizon.stellar.org/assets"
const headers = {
    "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/90.0.4430.212 Safari/537.36"
};
const LIVE_SNAPSHOT_MAX_AGE = 2 * 24 * 60 * 60;

async function getFundNav(fund: string): Promise<number> {
    const { FormattedQuoteResult } = await httpGet(`${CNBC_QUOTE_URL}?symbols=${fund}&requestMethod=itv&noform=1&fund=1&output=json`);
    const nav = Number(FormattedQuoteResult.FormattedQuote[0].last);
    if (!nav) throw new Error(`No CNBC NAV for ${fund}`);
    return nav;
}

async function getEtfMarketCap(fund: string): Promise<number> {
    const { market_cap } = await httpGet(`${ROBINHOOD_FUNDAMENTALS_URL}/${fund}/`);
    if (!Number(market_cap)) throw new Error(`No Robinhood market cap for ${fund}`);
    return Number(market_cap);
}

async function prefetch(options: FetchOptions): Promise<any> {
    const isHistorical = Date.now() / 1e3 - options.endTimestamp > LIVE_SNAPSHOT_MAX_AGE;
    for (const [fund, fundDetails] of offChainData) {
        if (isHistorical) {
            if (fund === "WTGXX") {
                //fund started on 7th Nov 2023, so we assume 0 yield before
                if (options.startOfDay < 1699315200) {
                    fundDetails.netYield = 0;
                    fundDetails.expenseRatio = 0;
                }
                else {
                    //Money market yields are almost equivalent to tbill yields, so the past days use the same rate as the live ones
                    fundDetails.expenseRatio = 0.25;
                    fundDetails.netYield = await get1MonthTBillYield(options.dateString);
                }
            }
        }
        else {
            if (fundDetails.type === "equity") {
                fundDetails.nav = await getFundNav(fund);
            }
            if (fundDetails.type === "yield") {
                //Money market yeilds are almost equivalent to tbill yields
                fundDetails.netYield = await get1MonthTBillYield(options.dateString);
            }

            if (fundDetails.type === "crypto") {
                fundDetails.aum = await getEtfMarketCap(fund);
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
        if (Date.now() / 1e3 - options.endTimestamp > LIVE_SNAPSHOT_MAX_AGE)
            throw new Error(`Stellar supply is a live Horizon snapshot, ${options.dateString} can't be refilled`);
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
        if (Date.now() / 1e3 - options.endTimestamp > LIVE_SNAPSHOT_MAX_AGE)
            throw new Error(`BTCW market cap is a live snapshot, ${options.dateString} can't be refilled`);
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
    methodology
}

export default adapter;