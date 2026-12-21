import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";

const chainConfig : any = {
    [CHAIN.ETHEREUM]: {
        start: "2025-07-24",
        vaults: [
            {
                token: "0x8c213ee79581ff4984583c6a801e5263418c4b86",
                vault: "0xfe6920eb6c421f1179ca8c8d4170530cdbdfd77a",
                name: "JTRSY",
            },
            {
                token: "0x5a0f93d040de44e78f251b03c43be9cf317dcf64",
                vault: "0x4880799ee5200fc58da299e965df644fbf46780b",
                name: "JAAA",
                badDataDays: ["2025-07-28"]
            },
            {
                token: "0x9477724bb54ad5417de8baff29e59df3fb4da74f",
                vault: "0x74a739ea1dc67c5a0179ebad665d1d3c4b80b712",
                name: "ACRDX",
            },
        ]
    },
    [CHAIN.AVAX]: {
        start: "2025-07-24",
        vaults: [
            {
                token: "0x58f93d6b1ef2f44ec379cb975657c132cbed3b6b",
                vault: "0x1121f4e21ed8b9bc1bb9a2952cdd8639ac897784",
                name: "JAAA",
            },
        ]
    },
    [CHAIN.PLUME]: {
        start: "2025-09-18",
        vaults: [
            {
                token: "0x9477724bb54ad5417de8baff29e59df3fb4da74f",
                vault: "0x354a9222571259457b2e98b2285b62e6a9bf4ed3",
                name: "ACRDX",
            },
            {
                token: "0xa5d465251fbcc907f5dd6bb2145488dfc6a2627b",
                vault: "0x818a3593340622c1d6a51b039e191f2f8c99a1f2",
                name: "JTRSY",
            },
        ]
    },
    [CHAIN.BASE]: {
        start: "2025-08-25",
        vaults: [
            {
                token: "0x5a0f93d040de44e78f251b03c43be9cf317dcf64",
                vault: "0x2aef271f00a9d1b0da8065d396f4e601dbd0ef0b",
                name: "JAAA",
            },
            {
                token: "0x8c213ee79581ff4984583c6a801e5263418c4b86",
                vault: "0x1adc510c58b0ee383034b0a42421f516d0baf283",
                name: "JTRSY",
            },
        ]
    },
    [CHAIN.MONAD]: {
        start: "2026-03-27",
        vaults: [
            {
                token: "0xc18e6f730896971a79d748e8dea61067a9bc6040",
                vault: "0x796ba8a2f2d80340ddb6ca8e43e7883812f13cd5",
                name: "JTRSY",
            },
            {
                token: "0xad48f183e586e92a591a610397ebf534609df797",
                vault: "0x926030b9912bd42b092151cfb2396499b967df3a",
                name: "JAAA",
            },
            {
                token: "0x2fabf1c784b8583d63c00c5c9c0377d8cf1a3245",
                vault: "0x082c62088669facc1fa9f056c5efc8cbccda39b2",
                name: "ACRDX",
            },
        ]
    },
    [CHAIN.PHAROS]: {
        start: "2026-03-30",
        vaults: [
            {
                token: "0xc18e6f730896971a79d748e8dea61067a9bc6040",
                vault: "0x160e0dd4c4f693b05eca83bc2ec6fd51954fc434",
                name: "JTRSY",
            },
            {
                token: "0xad48f183e586e92a591a610397ebf534609df797",
                vault: "0x499a9f1ec1d60e6d0d49d3812d326ea659efd6c2",
                name: "JAAA",
            },
        ]
    },
    [CHAIN.ARBITRUM]: {
        start: "2025-08-27",
        vaults: [
            {
                token: "0x8c213ee79581ff4984583c6a801e5263418c4b86",
                vault: "0x04ffdbd63626942d5cabf12120805465b7a17547",
                name: "JTRSY",
            },
            {
                token: "0x58f93d6b1ef2f44ec379cb975657c132cbed3b6b",
                vault: "0xbcdef6f4465b5a3e9122946a352d164da7612354",
                name: "JAAA",
            },
        ]
    },
    [CHAIN.BSC]: {
        start: "2026-01-05",
        vaults: [
            {
                token: "0x58f93d6b1ef2f44ec379cb975657c132cbed3b6b",
                vault: "0x9effaa5614c689fa12892379e097b3acad239961",
                name: "JAAA",
                assetDecimals: 18,
            },
            {
                token: "0xa5d465251fbcc907f5dd6bb2145488dfc6a2627b",
                vault: "0x5aa84705a2cb2054ed303565336f188e6bffbaf5",
                name: "JTRSY",
                assetDecimals: 18,
            },
        ]
    }
}

const expenseRatio : any = {
    "JTRSY": 0.25,
    "JAAA": 0.5,
    "ACRDX": 0.5,
}

// JAAA's management fee was 0.40% a year until its pool metadata first set expenseRatio 0.50 (Ethereum block 23633433, 2025-10-22)
const JAAA_FEE_CHANGE = 1761091200; // 2025-10-22 00:00 UTC
const JAAA_EXPENSE_RATIO_BEFORE_CHANGE = 0.4;

const ONE_YEAR_IN_SECONDS = 365 * 24 * 60 * 60;
const USDC_DECIMALS = 6;

async function fetch(options: FetchOptions) {
    const dailyFees = options.createBalances();
    const dailyRevenue = options.createBalances();
    const dailySupplySideRevenue = options.createBalances();

    const badDataDays = chainConfig[options.chain].vaults.map((v: any) => v.badDataDays);

    const tokenAddresses = chainConfig[options.chain].vaults.map((v: any) => v.token);
    const vaultAddresses = chainConfig[options.chain].vaults.map((v: any) => v.vault);
    const tokenNames = chainConfig[options.chain].vaults.map((v: any) => v.name);
    const assetDecimals = chainConfig[options.chain].vaults.map((v: any) => v.assetDecimals ?? USDC_DECIMALS);

    const totalSupplies = await options.api.multiCall({
        abi: "uint256:totalSupply",
        calls: tokenAddresses,
        permitFailure: true,
    })

    const decimals = await options.api.multiCall({
        abi: "uint8:decimals",
        calls: tokenAddresses,
        permitFailure: true,
    })

    const pricePerShareBefore = await options.fromApi.multiCall({
        abi: "uint256:pricePerShare",
        calls: vaultAddresses,
        permitFailure: true,
    })

    const pricePerShareAfter = await options.toApi.multiCall({
        abi: "uint256:pricePerShare",
        calls: vaultAddresses,
        permitFailure: true,
    })

    for (let i = 0; i < tokenAddresses.length; i++) {
        // pricePerShare is read as a string and is "0" until the vault's first price, so compare it as a number
        if (!totalSupplies[i] || !Number(pricePerShareBefore[i]) || !Number(pricePerShareAfter[i]) || !decimals[i] || badDataDays[i]?.includes(options.dateString)) {
            continue;
        }

        // windows ending on or before the change are charged the old JAAA rate
        const currentExpenseRatio = tokenNames[i] === "JAAA" && options.toTimestamp <= JAAA_FEE_CHANGE ? JAAA_EXPENSE_RATIO_BEFORE_CHANGE : expenseRatio[tokenNames[i]];
        if (currentExpenseRatio === undefined)
            throw new Error(`Expense ratio not found for token ${tokenNames[i]}`);

        const priceBefore = pricePerShareBefore[i] / (10 ** assetDecimals[i]);
        const priceAfter = pricePerShareAfter[i] / (10 ** assetDecimals[i]);
        const tokenDecimals = decimals[i];
        const tokenSupply = totalSupplies[i] / (10 ** tokenDecimals);

        const nav = priceAfter * tokenSupply;

        const expenseRatioForPeriod = currentExpenseRatio * (options.toTimestamp - options.fromTimestamp) / (ONE_YEAR_IN_SECONDS * 100);
        const managementFeesForPeriod = nav * expenseRatioForPeriod;

        dailyFees.addUSDValue(managementFeesForPeriod, METRIC.MANAGEMENT_FEES);
        dailyRevenue.addUSDValue(managementFeesForPeriod, METRIC.MANAGEMENT_FEES);

        const pricePerShareChange = priceAfter - priceBefore;
        const yieldForPeriod = pricePerShareChange * tokenSupply;

        dailyFees.addUSDValue(yieldForPeriod, METRIC.ASSETS_YIELDS);
        dailySupplySideRevenue.addUSDValue(yieldForPeriod, METRIC.ASSETS_YIELDS);

    }

    return {
        dailyFees,
        dailyRevenue,
        dailySupplySideRevenue,
        dailyProtocolRevenue: dailyRevenue,
    }
}

const methodology = {
    Fees: "Includes management fees and yields from all the vaults",
    Revenue: "Management fees from all the vaults",
    ProtocolRevenue: "All the revenue goes to the protocol",
    SupplySideRevenue: "Yields from all the vaults",
};

const breakdownMethodology = {
    Fees: {
        [METRIC.MANAGEMENT_FEES]: "0.25 to 0.5% annual management fees from all the vaults (JAAA 0.4% before 2025-10-22, 0.5% after)",
        [METRIC.ASSETS_YIELDS]: "Yields generated by the vaults based on their NAV",
    },
    Revenue: {
        [METRIC.MANAGEMENT_FEES]: "Management fees from all the vaults",
    },
    ProtocolRevenue: {
        [METRIC.MANAGEMENT_FEES]: "Management fees from all the vaults",
    },
    SupplySideRevenue: {
        [METRIC.ASSETS_YIELDS]: "Yields generated by the vaults based on their NAV",
    },
}

const adapter: SimpleAdapter = {
    version: 2,
    pullHourly: true,
    fetch,
    adapter: chainConfig,
    methodology,
    breakdownMethodology,
    allowNegativeValue: true,
}

export default adapter;
