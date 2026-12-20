import * as sdk from "@defillama/sdk"
import ADDRESSES from '../../helpers/coreAssets.json'
import { Chain, Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types"
import { CHAIN } from "../../helpers/chains"
import { METRIC } from "../../helpers/metrics"
import { queryAllium } from "../../helpers/allium"

interface chainContractsInterface {
    reUsd: string,
    reUsdPriceCalculator?: string,
    reUsde?: string,
    reUsdePriceCalculator?: string
    feeVaults?: string[]
}

const contracts: Record<Chain,chainContractsInterface>  = {
    [CHAIN.ETHEREUM]: {
        reUsd: ADDRESSES.ethereum.reUSD,
        reUsdPriceCalculator: "0xd1D104a7515989ac82F1AFDa15a23650411b05B8",
        reUsde: "0xdDC0f880ff6e4e22E4B74632fBb43Ce4DF6cCC5a",
        reUsdePriceCalculator: "0x1262A408DE54DB9ae3Fb3BB0e429C319fbEE9915",
        feeVaults: [
            "0x2DF87810fCF9b8e6a42adC5923Bc2EE0ca0467CA", // InstantRedemption (reUSD)
            "0x5e97e2a71e6c041e52cc5e5eb5895f983a69cf80", // feeVault() of WindowRedemption 0xD2e077d945Ec77B45Fbe4622E01F4C79e4bA389A (reUSDe)
        ],
    },
    [CHAIN.AVAX]: {
        reUsd: ADDRESSES.avax.reUSD,
        reUsdPriceCalculator: "0xdC481e538125a8542D3eC262d40415328f1b16C0",
        feeVaults: ["0xa7087c87028E8ecE44d867d8b822a3Ed21eD4ef7"]
    },
    [CHAIN.ARBITRUM]: {
        reUsd: "0x76cE01F0Ef25AA66cC5F1E546a005e4A63B25609",
        reUsdPriceCalculator: "0x5cD24d20E2F3C6742Be752Cb0f8c2531cA3b7425",
        feeVaults: ["0xBa16Fe5B0FC7344cfe649Dd60A05564cDc0bc7dF"]
    },
    [CHAIN.BASE]: {
        reUsd: "0x7D214438D0F27AfCcC23B3d1e1a53906aCE5CFEa",
        reUsdPriceCalculator: "0xcE53791EbFC01c68feFABe4fA6c257Bfb550CFAb",
        feeVaults: ["0x6D70D88BF47F26e9F3426Fb4ACaB663d1aAF6901"]

    },
    // reUSD bridged by CCIP burn-and-mint (docs.re.xyz/products/smart-contracts), priced with the Ethereum calculator
    [CHAIN.MONAD]: {
        reUsd: "0xD25f563e12FF616262F8c947feC108db934F8059",
    },
}
const feeRecordedEvent = "event FeeRecorded(address indexed token, uint256 amount)"
const SOLANA_REUSD_MINT = "2uxaYT1fVrp6Fg2BrxQcyKSW91hefM6dG9krpbeDiirT" // 9 decimals

async function getEthereumSharePriceChange(options: FetchOptions) {
    const calculator = contracts[CHAIN.ETHEREUM].reUsdPriceCalculator!
    const [blockFrom, blockTo] = await Promise.all([options.fromTimestamp - 1, options.toTimestamp].map(t => options.getBlock(t, CHAIN.ETHEREUM, {})))
    if (!blockFrom || !blockTo) throw new Error(`re-protocol: no Ethereum block for ${options.dateString}`)
    const [rateFrom, rateTo] = await Promise.all([blockFrom, blockTo].map(block =>
        new sdk.ChainApi({ chain: CHAIN.ETHEREUM, block }).call({ abi: 'uint256:getSharePrice', target: calculator })))
    return (Number(rateTo) - Number(rateFrom)) / 1e18
}

async function getFees(options: FetchOptions, token: string, priceCalculator?: string) {
    if (!priceCalculator) {
        const [rate, totalSupply] = await Promise.all([
            getEthereumSharePriceChange(options),
            options.toApi.call({ abi: 'uint256:totalSupply', target: token })
        ])
        return rate * totalSupply / 1e18
    }
    const [rateFrom, rateTo, totalSupply] = await Promise.all([
        options.fromApi.call({ abi: 'uint256:getSharePrice', target: priceCalculator}),
        options.toApi.call({ abi: 'uint256:getSharePrice', target: priceCalculator}),
        options.toApi.call({ abi: 'uint256:totalSupply', target: token})
    ])
    const rate = (Number(rateTo) - Number(rateFrom)) / 1e18
    const fees = rate * totalSupply / 1e18
    return fees
}

async function getSolanaFees(options: FetchOptions) {
    const { endTimestamp } = options
    const rows = await queryAllium(`
        WITH checks AS (
            SELECT EXISTS (SELECT 1 FROM solana.assets.balances
                WHERE block_timestamp >= TO_TIMESTAMP_NTZ(${endTimestamp})
                  AND block_timestamp < TO_TIMESTAMP_NTZ(${endTimestamp + 900})) AS indexed
        ),
        latest AS (
            SELECT raw_balance_str
            FROM solana.assets.balances
            WHERE mint = '${SOLANA_REUSD_MINT}'
              AND block_timestamp >= '2026-06-01'
              AND block_timestamp < TO_TIMESTAMP_NTZ(${endTimestamp})
            QUALIFY ROW_NUMBER() OVER (PARTITION BY token_account ORDER BY block_slot DESC, txn_index DESC) = 1
        )
        SELECT c.indexed, (SELECT COALESCE(SUM(raw_balance_str::NUMBER(38, 0)), 0)::VARCHAR FROM latest) AS supply_raw
        FROM checks c
    `)
    if (!rows[0]?.indexed)
        throw new Error(`re-protocol: Allium has not indexed Solana balances past ${new Date(endTimestamp * 1e3).toISOString()} yet`)
    return await getEthereumSharePriceChange(options) * Number(rows[0].supply_raw) / 1e9
}

async function fetch(options: FetchOptions) {
    const dailyFees = options.createBalances()
    const dailyRevenue = options.createBalances()
    const dailySupplySideRevenue = options.createBalances()
    const dailyUserFees = options.createBalances()

    if (options.chain === CHAIN.SOLANA) {
        const solanaFees = await getSolanaFees(options)
        dailyFees.addUSDValue(solanaFees, METRIC.ASSETS_YIELDS)
        dailySupplySideRevenue.addUSDValue(solanaFees, METRIC.ASSETS_YIELDS)
        return { dailyFees, dailyRevenue, dailySupplySideRevenue, dailyUserFees }
    }

    const { reUsd, reUsde, reUsdPriceCalculator, reUsdePriceCalculator, feeVaults } = contracts[options.chain]
    const reUsdFees = await getFees(options, reUsd, reUsdPriceCalculator)
    dailyFees.addUSDValue(reUsdFees, METRIC.ASSETS_YIELDS)
    dailySupplySideRevenue.addUSDValue(reUsdFees, METRIC.ASSETS_YIELDS)
    if (reUsde && reUsdePriceCalculator) {
        const reUsdeFees = await getFees(options, reUsde, reUsdePriceCalculator)
        dailyFees.addUSDValue(reUsdeFees, METRIC.ASSETS_YIELDS)
        dailySupplySideRevenue.addUSDValue(reUsdeFees, METRIC.ASSETS_YIELDS)
    }
    if (feeVaults?.length) {
        const feesRecorded = await options.getLogs({ targets: feeVaults, eventAbi: feeRecordedEvent })
        feesRecorded.forEach(log => dailyUserFees.add(log.token, log.amount, METRIC.MINT_REDEEM_FEES))
    }
    dailyFees.addBalances(dailyUserFees)
    dailyRevenue.addBalances(dailyUserFees)

    return {
        dailyFees,
        dailyRevenue,
        dailySupplySideRevenue,
        dailyUserFees
    }
}

const adapter : SimpleAdapter = {
    version: 1, // Allium Solana balances lag 10-40 min, so hourly v2 runs would throw most hours
    fetch,
    chains: [CHAIN.ETHEREUM, CHAIN.AVAX, CHAIN.ARBITRUM, CHAIN.BASE, [CHAIN.MONAD, { start: '2026-08-21' }], [CHAIN.SOLANA, { start: '2026-06-10' }]],
    dependencies: [Dependencies.ALLIUM],
    allowNegativeValue: true, // getSharePrice can decrease, which books a negative yield
    methodology: {
        Fees: "Yield accrued by reUSD and reUSDe, plus mint and redemption fees recorded in the fee vaults, including the fee on reUSDe quarterly window redemptions",
        Revenue: "Mint and redemption fees users pay, held in Re's fee vaults",
        SupplySideRevenue: "Yield accrued by reUSD and reUSDe, distributed to token holders",
        UserFees: "Mint and redemption fees users pay, recorded in the fee vaults",
    },
    breakdownMethodology: {
        Fees: {
            [METRIC.ASSETS_YIELDS]: "Yield accrued by reUSD and reUSDe from deposited assets",
            [METRIC.MINT_REDEEM_FEES]: "Mint and redemption fees recorded in the fee vaults, including the fee on reUSDe quarterly window redemptions",
        },
        Revenue: {
            [METRIC.MINT_REDEEM_FEES]: "Mint and redemption fees recorded in the fee vaults",
        },
        SupplySideRevenue: {
            [METRIC.ASSETS_YIELDS]: "Yield accrued by reUSD and reUSDe, distributed to token holders",
        },
        UserFees: {
            [METRIC.MINT_REDEEM_FEES]: "Mint and redemption fees recorded in the fee vaults",
        },
    }
}

export default adapter
