import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import ADDRESSES from "../../helpers/coreAssets.json";
import { METRIC } from "../../helpers/metrics";

type PoolConfig = {
    address: string;
    feeModel: "legacy" | "dark_pools_v2";
    tokenXOverride?: string;
    tokenYOverride?: string;
};

const POOLS_BY_CHAIN: Record<string, readonly PoolConfig[]> = {
    [CHAIN.BASE]: [
        {
            address: "0x6Ccc8223532fff07f47EF4311BEB3647326894Ab",
            feeModel: "legacy",
        },
        {
            // Multi-token pool: emits no SwapExecuted, so nothing is counted here yet.
            address: "0x00003bf45Ce34Bf1BeA78669f9A40ee630e11b99",
            feeModel: "dark_pools_v2",
        },
        {
            address: "0x0000eFC4ec03a7c47D3a38A9Be7Ff1d52dD01b99",
            feeModel: "dark_pools_v2",
        },
        {
            // USDC/cbBTC, same owner() as the three above
            address: "0xcb1c06554772bc855d81a6be648cc599710e1b99",
            feeModel: "dark_pools_v2",
        },
    ],
    [CHAIN.MONAD]: [
        {
            address: "0x0000a8fd148694aE3E17c079Ce4BBF8187758888",
            feeModel: "dark_pools_v2",
        },
    ],
    [CHAIN.BSC]: [
        {
            // BNB/USDT pool from TVL PR: https://github.com/DefiLlama/DefiLlama-Adapters/pull/20239
            address: "0x00007904d186680C709519e71f4Dc3e2Df8f1b99",
            feeModel: "dark_pools_v2",
            tokenXOverride: ADDRESSES.bsc.WBNB,
        },
        {
            // BTCB/USDT pool from TVL PR: https://github.com/DefiLlama/DefiLlama-Adapters/pull/20239
            address: "0x0B1ce37bc7eE857916B4e2dF9F69775c36831B99",
            feeModel: "dark_pools_v2",
        },
    ],
} as const;

const poolAbis = {
    tokenX: "address:X",
    tokenY: "address:Y",
    treasuryShareBps: "uint24:treasuryShareBps",
    bps: "uint256:BPS",
};

const swapEvent =
    "event SwapExecuted(address recipient, bool xToY, uint256 dx, uint256 dy, uint256 fee)";

// https://github.com/Lunarbase-Lab/LunarBaseIntegrations/blob/main/mainnet/diamond-v2.json
const V2_CORE = "0x00008A130e1a6B9195c17818cACF5d9990AA1B99";
const V2_START_BLOCK = 139262175;
const v2SwapEvent =
    "event SwapExecuted(address indexed router, address indexed assetIn, address indexed assetOut, bool exactIn, uint256 amountIn, uint256 amountOut, int256 edgeCash, uint256 treasuryFee, uint256 partnerFee, uint32 partnerFeeRemainderAfter)";

const v2Token = (asset: string) => asset.toLowerCase() === ADDRESSES.GAS_TOKEN_2 ? ADDRESSES.bsc.WBNB : asset;

const toBigIntOrZero = (value: any): bigint => {
    if (value === null || value === undefined) return 0n;
    if (typeof value === "bigint") return value;
    if (typeof value === "number") return BigInt(Math.trunc(value));
    return BigInt(value.toString());
};

const isInvalidCallResult = (value: any): boolean => {
    if (value === null || value === undefined) return true;
    return value instanceof Error || (typeof value === "object" && "error" in value);
};

const fetch = async (options: FetchOptions) => {
    const dailyVolume = options.createBalances();
    const dailyFees = options.createBalances();
    const dailySupplySideRevenue = options.createBalances();
    const dailyProtocolRevenue = options.createBalances();
    const toBlock = await options.getToBlock();

    const result = () => ({
        dailyVolume,
        dailyFees,
        dailyUserFees: dailyFees.clone(),
        dailySupplySideRevenue,
        dailyProtocolRevenue,
        dailyRevenue: dailyProtocolRevenue.clone(),
    });

    const POOLS = POOLS_BY_CHAIN[options.chain as keyof typeof POOLS_BY_CHAIN] ?? [];
    const POOL_ADDRESSES = POOLS.map(({ address }) => address);
    const LEGACY_POOL_ADDRESSES = POOLS
        .filter(({ feeModel }) => feeModel === "legacy")
        .map(({ address }) => address);

    if (POOL_ADDRESSES.length === 0) {
        return result();
    }

    const swapLogs = await options.getLogs({
        targets: POOL_ADDRESSES,
        eventAbi: swapEvent,
        flatten: false,
        toBlock,
    });

    // `options.api` is already pinned to this slice's `toBlock`, so these reads stay historical.
    const [tokenXs, tokenYs, legacyTreasuryShareBpsValues, legacyTotalBpsValues] = await Promise.all([
        options.api.multiCall({ abi: poolAbis.tokenX, calls: POOL_ADDRESSES, permitFailure: true }),
        options.api.multiCall({ abi: poolAbis.tokenY, calls: POOL_ADDRESSES, permitFailure: true }),
        options.api.multiCall({ abi: poolAbis.treasuryShareBps, calls: LEGACY_POOL_ADDRESSES, permitFailure: true }),
        options.api.multiCall({ abi: poolAbis.bps, calls: LEGACY_POOL_ADDRESSES, permitFailure: true }),
    ]);
    const legacyPoolParamsByAddress = new Map(
        LEGACY_POOL_ADDRESSES.map((address, index) => [
            address,
            {
                treasuryShareBps: legacyTreasuryShareBpsValues[index],
                totalBps: legacyTotalBpsValues[index],
            },
        ]),
    );

    for (let i = 0; i < POOLS.length; i++) {
        const { address: pool, feeModel, tokenXOverride, tokenYOverride } = POOLS[i];
        const tokenX = tokenXOverride ?? tokenXs[i];
        const tokenY = tokenYOverride ?? tokenYs[i];
        const logs = swapLogs[i];
        if (!logs?.length) continue;
        if (typeof tokenX !== "string" || typeof tokenY !== "string") {
            throw new Error(`Failed to resolve token pair for ${pool}`);
        }

        const legacyPoolParams = legacyPoolParamsByAddress.get(pool);
        const treasuryShareBps = legacyPoolParams?.treasuryShareBps;
        const totalBps = legacyPoolParams?.totalBps;
        // Only the fee split needs these params; volume/fees are always counted.
        const legacyParamsValid =
            !isInvalidCallResult(treasuryShareBps) && !isInvalidCallResult(totalBps);
        if (feeModel === "legacy" && !legacyParamsValid) {
            console.warn(`LunarBase pool ${pool} at block ${toBlock}: fee split params unresolved; counting volume/fees, skipping protocol/supply split`);
        }

        for (const log of logs) {
            const { xToY, dx, dy, fee } = log;
            // `SwapExecuted` encodes amounts per pool axis, so input-side volume is:
            // xToY -> dx (X in), yToX -> dy (Y in).
            const volumeToken = xToY ? tokenX : tokenY;
            const volumeAmount = xToY ? dx : dy;
            dailyVolume.add(volumeToken, volumeAmount);

            // Fee is taken from the output side: xToY -> fee in Y, yToX -> fee in X.
            const feeToken = xToY ? tokenY : tokenX;
            const feeBig = toBigIntOrZero(fee);
            dailyFees.add(feeToken, feeBig, METRIC.SWAP_FEES);

            if (feeModel === "legacy") {
                if (!legacyParamsValid) {
                    // Split params unreadable: default the fee to supply-side so
                    // dailyFees stays == supply + protocol. Matches on-chain reality
                    // (treasuryShareBps is 0, so the whole fee is supply-side anyway).
                    dailySupplySideRevenue.add(feeToken, feeBig, METRIC.SWAP_FEES);
                    continue;
                }
                const treasuryShareBpsBig = toBigIntOrZero(treasuryShareBps);
                const totalBpsBig = toBigIntOrZero(totalBps);

                // Legacy PMM pools expose a direct treasuryShare/BPS split.
                const protocolFee = totalBpsBig > 0n ? (feeBig * treasuryShareBpsBig) / totalBpsBig : 0n;
                const supplySideFee = feeBig - protocolFee;
                dailyProtocolRevenue.add(feeToken, protocolFee, METRIC.SWAP_FEES);
                dailySupplySideRevenue.add(feeToken, supplySideFee, METRIC.SWAP_FEES);
                continue;
            }

            // dark_pools_v2: the fee is an embedded spread that accrues to the
            // market-maker/settler filling the order, not the protocol treasury.
            // Book it as supply-side (liquidity-provider) revenue.
            dailySupplySideRevenue.add(feeToken, feeBig, METRIC.SWAP_FEES);
        }
    }

    if (options.chain === CHAIN.BSC && toBlock >= V2_START_BLOCK) {
        // The shared V2 contract emits one SwapExecuted per swap across all pairs.
        const logs = await options.getLogs({ target: V2_CORE, eventAbi: v2SwapEvent, toBlock });
        for (const { assetIn, assetOut, amountIn, treasuryFee, partnerFee } of logs) {
            dailyVolume.add(v2Token(assetIn), amountIn);

            // Both fees are in the output asset. PartnerFeeTaken repeats the partner share.
            const feeToken = v2Token(assetOut);
            dailyFees.add(feeToken, BigInt(treasuryFee) + BigInt(partnerFee), METRIC.SWAP_FEES);
            dailyProtocolRevenue.add(feeToken, treasuryFee, METRIC.SWAP_FEES);
            dailySupplySideRevenue.add(feeToken, partnerFee, METRIC.SWAP_FEES);
        }
    }

    return result();
};

const methodology = {
    Volume: "Value of the input asset for each swap across LunarBase V1 and V2 pools.",
    Fees: "V1 swap spreads plus V2 treasury and partner fees charged in the output asset.",
    UserFees: "Traders pay the V1 spread or the combined V2 treasury and partner fees.",
    SupplySideRevenue: "Market makers and liquidity providers earn V1 spreads net of the legacy treasury share, and integrators earn V2 partner fees.",
    Revenue: "The protocol earns the legacy treasury share and V2 treasury fees.",
    ProtocolRevenue: "The protocol earns the legacy treasury share and V2 treasury fees.",
};

const breakdownMethodology = {
    Fees: {
        [METRIC.SWAP_FEES]: methodology.Fees,
    },
    UserFees: {
        [METRIC.SWAP_FEES]: methodology.UserFees,
    },
    SupplySideRevenue: {
        [METRIC.SWAP_FEES]: methodology.SupplySideRevenue,
    },
    ProtocolRevenue: {
        [METRIC.SWAP_FEES]: methodology.ProtocolRevenue,
    },
    Revenue: {
        [METRIC.SWAP_FEES]: methodology.Revenue,
    },
};

const adapter: SimpleAdapter = {
    version: 2,
    pullHourly: true,
    adapter: {
        [CHAIN.BASE]: { fetch, start: "2026-03-19" },
        [CHAIN.MONAD]: { fetch, start: "2026-04-30" },
        [CHAIN.BSC]: { fetch, start: "2026-07-25" },
    },
    methodology,
    breakdownMethodology,
};

export default adapter;
