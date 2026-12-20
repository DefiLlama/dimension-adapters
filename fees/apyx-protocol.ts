import { zeroPadValue } from "ethers"
import { FetchOptions, SimpleAdapter } from "../adapters/types"
import { CHAIN } from "../helpers/chains"
import { METRIC } from "../helpers/metrics"

const APYUSD_VAULT = "0x38EEb52F0771140d10c4E9A9a72349A329Fe8a6A"
const APXUSD = "0x98A878b1Cd98131B271883B390f68D2c90674665"
const UNLOCK_RECEIPT = "0x9bf51f33955ec70f87c4b5c49441815589043237" // holds redeemed apxUSD since 2026-05-27
const FEE_WALLET = "0x6f93635f2a1c19b4f7f1bd9ba655f6a073c629dc" // feeWallet() of the vault and of the unlock receipt
// apxUSD held $1 until it lost its peg on 2026-06-02; DefiLlama prices it as coingecko:apxusd
// up to 2026-06-05 and by its ethereum address from then
const APXUSD_PRICED_FROM = 1780444800 // 2026-06-03 00:00 UTC
const APXUSD_ADDRESS_PRICED_FROM = 1780660800 // 2026-06-05 12:00 UTC

const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"
const transferAbi = "event Transfer(address indexed from, address indexed to, uint256 value)"
const EARLY_UNLOCK_FEES = "Early Unlock Fees"
const UNLOCK_FEES_RECYCLED_AS_YIELD = "Unlock Fees Recycled As Yield"

// fee wallet → YieldDistributor → vault vesting, tx 0x7881a83b407a75fbe38a9b100651f38505af0817044676855432e142ecdeda7f, vested over 7 days
const FEES_RECYCLED_AS_YIELD = [{ amount: 274118.497, vestStart: 1781213603, vestEnd: 1781213603 + 7 * 86400 }]

// apxUSD is not pegged 1:1 to USD, so amounts are booked as the token once it left $1
const addApxUsd = (options: FetchOptions, balances: ReturnType<FetchOptions["createBalances"]>, amount: number, label: string) => {
    if (options.startTimestamp < APXUSD_PRICED_FROM) balances.addUSDValue(amount, label)
    else if (options.startTimestamp < APXUSD_ADDRESS_PRICED_FROM) balances.addCGToken("apxusd", amount, label)
    else balances.add(APXUSD, amount * 1e18, label)
}

const fetch = async (options: FetchOptions) => {
    const dailyFees = options.createBalances()
    const dailySupplySideRevenue = options.createBalances()
    const dailyRevenue = options.createBalances()

    const [oldAssets, newAssets, oldShares, newShares] = await Promise.all([
        options.fromApi.call({ abi: "uint256:totalAssets", target: APYUSD_VAULT }),
        options.toApi.call({ abi: "uint256:totalAssets", target: APYUSD_VAULT }),
        options.fromApi.call({ abi: "uint256:totalSupply", target: APYUSD_VAULT }),
        options.toApi.call({ abi: "uint256:totalSupply", target: APYUSD_VAULT }),
    ])

    const oldPrice = Number(oldShares) > 0 ? Number(oldAssets) / Number(oldShares) : 1
    const newPrice = Number(newShares) > 0 ? Number(newAssets) / Number(newShares) : 1
    const yieldApxUsd = (newPrice - oldPrice) * Number(newShares) / 1e18

    addApxUsd(options, dailyFees, yieldApxUsd, METRIC.ASSETS_YIELDS)
    addApxUsd(options, dailySupplySideRevenue, yieldApxUsd, METRIC.ASSETS_YIELDS)

    // the vault pays the 0.1% unlocking fee at redemption, the unlock receipt pays the early unlock fee at claim
    const feeTransfers = await options.getLogs({
        target: APXUSD,
        eventAbi: transferAbi,
        topics: [TRANSFER_TOPIC, [APYUSD_VAULT, UNLOCK_RECEIPT].map(i => zeroPadValue(i, 32)), zeroPadValue(FEE_WALLET, 32)] as any,
    })

    for (const log of feeTransfers) {
        const label = log.from.toLowerCase() === UNLOCK_RECEIPT ? EARLY_UNLOCK_FEES : METRIC.MINT_REDEEM_FEES
        addApxUsd(options, dailyFees, Number(log.value) / 1e18, label)
        addApxUsd(options, dailyRevenue, Number(log.value) / 1e18, label)
    }

    for (const { amount, vestStart, vestEnd } of FEES_RECYCLED_AS_YIELD) {
        const overlap = Math.min(options.endTimestamp, vestEnd) - Math.max(options.startTimestamp, vestStart)
        if (overlap <= 0) continue
        const vestedInWindow = amount * overlap / (vestEnd - vestStart)
        addApxUsd(options, dailyFees, -vestedInWindow, UNLOCK_FEES_RECYCLED_AS_YIELD)
        addApxUsd(options, dailyRevenue, -vestedInWindow, UNLOCK_FEES_RECYCLED_AS_YIELD)
    }

    // DefiLlama has hours with no apxUSD price on either key (all of 2026-07-07); throw rather than store $0
    if ((yieldApxUsd !== 0 || feeTransfers.length) && await dailyFees.getUSDValue() === 0)
        throw new Error("Missing apxUSD price")

    return {
        dailyFees,
        dailySupplySideRevenue,
        dailyRevenue,
        dailyProtocolRevenue: dailyRevenue,
    }
}

const methodology = {
    Fees: "Total yield earned on RWA backing assets (share price appreciation) plus withdrawal fees (0.1% unlocking fee on apyUSD redemptions and the early unlock fee on claims made before the full unlock period). Unlock fees the protocol later paid into the vault as yield are counted once.",
    SupplySideRevenue: "Yield distributed to apyUSD vault depositors via share price appreciation.",
    Revenue: "0.1% unlocking fee on apyUSD redemptions and the early unlock fee on claims made before the full unlock period, less unlock fees the protocol paid into the vault as depositor yield.",
    ProtocolRevenue: "All the revenue goes to the protocol",
}

const breakdownMethodology = {
    Fees: {
        [METRIC.ASSETS_YIELDS]: "Total yield earned on RWA backing assets (share price appreciation).",
        [METRIC.MINT_REDEEM_FEES]: "Withdrawal fees (0.1% unlocking fee on apyUSD redemptions).",
        [EARLY_UNLOCK_FEES]: "Fee on redeemed apxUSD claimed before the full unlock period, declining with time since the redemption.",
        [UNLOCK_FEES_RECYCLED_AS_YIELD]: "Unlock fees the protocol paid into the vault as yield, subtracted as they vest because Assets Yields already includes them.",
    },
    Revenue: {
        [METRIC.MINT_REDEEM_FEES]: "0.1% unlocking fee on apyUSD redemptions.",
        [EARLY_UNLOCK_FEES]: "Fee on redeemed apxUSD claimed before the full unlock period, declining with time since the redemption.",
        [UNLOCK_FEES_RECYCLED_AS_YIELD]: "Unlock fees the protocol paid into the vault as depositor yield, subtracted as they vest.",
    },
    ProtocolRevenue: {
        [METRIC.MINT_REDEEM_FEES]: "All the revenue goes to the protocol",
        [EARLY_UNLOCK_FEES]: "All the revenue goes to the protocol",
        [UNLOCK_FEES_RECYCLED_AS_YIELD]: "Unlock fees the protocol paid into the vault as depositor yield, subtracted as they vest.",
    },
    SupplySideRevenue: {
        [METRIC.ASSETS_YIELDS]: "Yield distributed to apyUSD vault depositors via share price appreciation.",
    },
}

const adapter: SimpleAdapter = {
    version: 2,
    pullHourly: true,
    chains: [CHAIN.ETHEREUM],
    fetch,
    start: "2026-02-17",
    methodology,
    breakdownMethodology,
    allowNegativeValue: true,
}

export default adapter
