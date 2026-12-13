import * as sdk from "@defillama/sdk";
import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import fetchURL from "../../utils/fetchURL";
import { getEnv } from "../../helpers/env";
import { sleep } from "../../utils/utils";
import { queryAllium } from "../../helpers/allium";

// Ignoring Paxos USD as most of it is backed by cash.
const stablecoinConfig = {
    "Binance USD": {
        id: 4,
        start: '2020-04-17'
    },
    "PayPal USD": {
        id: 120,
        start: '2023-08-08'
    },
    "Global Dollar": {
        id: 286,
        start: '2024-10-16' // first USDG mint on Ethereum (5,000,000 USDG)
    },
}

// stablecoins.llama.fi has Global Dollar (USDG) supply only from 2025-07-12; earlier days read it on chain
const USDG_API_START = '2025-07-12'
const USDG_ETHEREUM = '0xe343167631d89B6Ffc58B88d6b7fB0228795491D' // 6 decimals; Ink is not added, as in the stablecoin API's total from 2025-07-12
const USDG_SOLANA_MINT = '2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH' // 6 decimals
const USDG_SOLANA_START = '2025-02-18' // first mint 2025-02-17; no Solana supply at the start of earlier days

async function getUsdgSupplyOnChain(options: FetchOptions) {
    const block = await options.getBlock(options.fromTimestamp, CHAIN.ETHEREUM, {})
    const ethereumSupply = await sdk.api2.abi.call({ target: USDG_ETHEREUM, abi: 'erc20:totalSupply', chain: CHAIN.ETHEREUM, block })
    if (options.dateString < USDG_SOLANA_START) return Number(ethereumSupply) / 1e6
    const rows = await queryAllium(`
        WITH latest AS (
            SELECT raw_balance_str
            FROM solana.assets.balances
            WHERE mint = '${USDG_SOLANA_MINT}'
              AND block_timestamp >= '2025-02-01'
              AND block_timestamp < TO_TIMESTAMP_NTZ(${options.fromTimestamp})
            QUALIFY ROW_NUMBER() OVER (PARTITION BY token_account ORDER BY block_slot DESC, txn_index DESC) = 1
        )
        SELECT COALESCE(SUM(raw_balance_str::NUMBER(38, 0)), 0)::VARCHAR AS supply_raw FROM latest
    `)
    if (!(Number(rows[0]?.supply_raw) > 0))
        throw new Error(`paxos: no USDG Solana supply from Allium for ${options.dateString}`)
    return (Number(ethereumSupply) + Number(rows[0].supply_raw)) / 1e6
}

const ONE_YEAR_IN_SECONDS = 365 * 24 * 60 * 60;

async function fetch(options: FetchOptions) {
    const FRED_API_KEY = getEnv("FRED_API_KEY");

    if (!FRED_API_KEY) {
        throw new Error("FRED_API_KEY is not set");
    }

    const dailyFees = options.createBalances();
    const dailyRevenue = options.createBalances();
    const dailySupplySideRevenue = options.createBalances();

    const oneMonthAgo = new Date((options.fromTimestamp * 1000) - 30 * 24 * 60 * 60 * 1000).toISOString().split("T")[0];
    const tbillYieldData = await fetchURL(`https://api.stlouisfed.org/fred/series/observations?series_id=DTB3&observation_start=${oneMonthAgo}&observation_end=${options.dateString}&api_key=${FRED_API_KEY}&file_type=json`)
    const latestObservation = tbillYieldData.observations.findLast((obs: any) => obs.value !== '.');

    if (!latestObservation) {
        throw new Error("No valid tbill yield data found");
    }

    const tbillYield = Number(latestObservation.value);

    const findClosest = (circulatingData: any) => {
        return circulatingData.tokens.findLast((token: any) => token.date <= options.fromTimestamp)
    }

    for (const [name, config] of Object.entries(stablecoinConfig)) {
        if (options.dateString < config.start) {
            dailyFees.addUSDValue(0, `Yields from ${name} backing`)
            continue;
        }

        let circulating: number
        if (name === "Global Dollar" && options.dateString < USDG_API_START) {
            circulating = await getUsdgSupplyOnChain(options)
        } else {
            const circulatingData = await fetchURL(`https://stablecoins.llama.fi/stablecoin/${config.id}`)
            const closestCirculatingData = findClosest(circulatingData)

            if (!closestCirculatingData) {
                throw new Error("No valid circulating data found");
            }

            circulating = closestCirculatingData.circulating.peggedUSD
        }

        const fees = circulating * tbillYield * (options.toTimestamp - options.fromTimestamp) / (ONE_YEAR_IN_SECONDS * 100)
        dailyFees.addUSDValue(fees, `Yields from ${name} backing`)
        
        if(name === "Global Dollar") {
            dailySupplySideRevenue.addUSDValue(fees, `Yields to Global Dollar partners`)
        } else {
            dailyRevenue.addUSDValue(fees, `Yields from ${name} backing`)
        }

        await sleep(500)
    }

    return {
        dailyFees,
        dailyRevenue,
        dailyProtocolRevenue: dailyRevenue,
        dailySupplySideRevenue,
    }
}

const methodology = {
    Fees: "Yields from various stablecoins backing assets (Tbills, money market funds, repurchase agreements) issued by Paxos.",
    Revenue: "All the yields from Paypal USD and Binance USD backing are revenue for Paxos.",
    ProtocolRevenue: "All the yields from Paypal USD and Binance USD backing are revenue for Paxos.",
    SupplySideRevenue: "All the yields from Global Dollar backing are distributed to Global Dollar partners.",
}

const breakdownMethodology = {
    Fees: {
        "Yields from Binance USD backing": "Yields from Binance USD backing assets (Tbills, money market funds, repurchase agreements).",
        "Yields from PayPal USD backing": "Yields from PayPal USD backing assets (Tbills, money market funds, repurchase agreements).",
        "Yields from Global Dollar backing": "Yields from Global Dollar backing assets (Tbills, money market funds, repurchase agreements).",
    },
    Revenue: {
        "Yields from Binance USD backing": "Yields from Binance USD backing assets (Tbills, money market funds, repurchase agreements).",
        "Yields from PayPal USD backing": "Yields from PayPal USD backing assets (Tbills, money market funds, repurchase agreements).",
    },
    ProtocolRevenue: {
        "Yields from Binance USD backing": "Yields from Binance USD backing assets (Tbills, money market funds, repurchase agreements).",
        "Yields from PayPal USD backing": "Yields from PayPal USD backing assets (Tbills, money market funds, repurchase agreements).",
    },
    SupplySideRevenue: {
        "Yields to Global Dollar partners": "Yields from Global Dollar backing are distributed to Global Dollar partners.",
    }
}

const adapter: SimpleAdapter = {
    fetch,
    chains: [CHAIN.OFF_CHAIN],
    start: '2020-04-17',
    dependencies: [Dependencies.ALLIUM],
    methodology,
    breakdownMethodology,
}

export default adapter;
