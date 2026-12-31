import { Adapter, FetchOptions, FetchResultV2 } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";
import { getConfig } from "../helpers/cache";

const VAULTS_API = "https://api.nest.credit/v1/vaults";

const FEE_RATE_BASE = 1e4;
const YEAR_IN_SECS = 365 * 24 * 60 * 60;

// 28.3M USDC management fee accrued by mistake on the treasury hub, waived in full by Nest in 0x86bf48875945e7759a211028994f7be6225b8a55dd01520ba0e8aa2e5b5b9861
const WAIVED_FEE_TX = "0x45ae03a45debb3e180e88a4873bc357993395f9bc1c2319b051780fe99ea634f";

const abis = {
    totalSupply: "uint256:totalSupply",
    decimals: "uint8:decimals",
    base: "address:base",
    exchangeRateUpdated: "event ExchangeRateUpdated(uint96 oldRate, uint96 newRate, uint64 currentTime)",
    // feeType 0 = management, 1 = performance; amount in base() raw units. https://github.com/plumenetwork/nest-protocol/blob/main/contracts/accountant/NestHubAccountant.sol
    feeAccrued: "event FeeAccrued(uint8 indexed feeType, uint256 amount)",
    // V1: payoutAddress, feesOwedInBase, totalSharesLastUpdate, exchangeRate, upper, lower, lastUpdateTimestamp, isPaused, minimumUpdateDelay, platformFee
    accountantStateV1: "function accountantState() view returns(address,uint128,uint128,uint96,uint16,uint16,uint64,bool,uint32,uint16)",
};

const chainConfig: Record<string, { start: string, chainNameInApi: string }> = {
    [CHAIN.ETHEREUM]: { start: "2025-03-01", chainNameInApi: "mainnet" },
    [CHAIN.PLUME]: { start: "2025-03-01", chainNameInApi: "plume" },
    [CHAIN.BSC]: { start: "2025-03-01", chainNameInApi: "bsc" },
    [CHAIN.ARBITRUM]: { start: "2025-03-01", chainNameInApi: "arbitrum" },
    [CHAIN.PLASMA]: { start: "2025-11-01", chainNameInApi: "plasma" },
    [CHAIN.WC]: { start: "2025-12-17", chainNameInApi: "worldchain" },
    [CHAIN.MONAD]: { start: "2026-09-30", chainNameInApi: "monad" },
}

async function prefetch() {
    const { data } = await getConfig('nestcredit', VAULTS_API);
    return data
        .filter((v: any) => v.slug !== "nest-test-vault")
        .map((v: any) => ({
            vault: v.vaultAddress,
            accountant: v.accountantAddress,
            nestAccountant: v.nestAccountant ? { address: v.nestAccountant.address, chain: v.nestAccountant.chain } : null,
            chains: Object.keys(v.chain),
        }));
}

const fetch = async (options: FetchOptions): Promise<FetchResultV2> => {
    const dailyFees = options.createBalances();
    const dailySupplySideRevenue = options.createBalances();
    const dailyProtocolRevenue = options.createBalances();

    const { chainNameInApi } = chainConfig[options.chain];
    const toBlock = Number(await options.getToBlock());

    const vaultsOnChain = options.preFetchedResults.filter((v: any) => v.chains.includes(chainNameInApi));
    // After nestAccountant.startBlock, rates and hub fees live on nestAccountant; otherwise keep the legacy Veda accountant.
    const resolved = vaultsOnChain.map((v: any) => {
        const cfg = v.nestAccountant?.chain?.[chainNameInApi];
        const useNest = Boolean(cfg && toBlock >= Number(cfg.startBlock));
        return {
            vault: v.vault,
            accountant: useNest ? v.nestAccountant.address : v.accountant,
            isHub: useNest && cfg.accountantType === "hub",
            isLegacy: !useNest,
        };
    });

    const vaults = resolved.map((v: any) => v.vault);
    const accountants = resolved.map((v: any) => v.accountant);

    if (vaults.length === 0) {
        return { dailyFees, dailyRevenue: dailyProtocolRevenue, dailyProtocolRevenue, dailySupplySideRevenue };
    }

    const [totalSupplies, decimals, tokens, accountantStates] = await Promise.all([
        options.api.multiCall({
            abi: abis.totalSupply,
            calls: vaults,
            permitFailure: true,
        }),
        options.api.multiCall({
            abi: abis.decimals,
            calls: vaults,
            permitFailure: true,
        }),
        options.api.multiCall({
            abi: abis.base,
            calls: accountants,
            permitFailure: true,
        }),
        options.api.multiCall({
            abi: abis.accountantStateV1,
            calls: accountants,
            permitFailure: true,
        }),
    ]);

    const exchangeRateUpdatedLogs = await options.getLogs({
        eventAbi: abis.exchangeRateUpdated,
        targets: accountants,
        flatten: false,
    });

    const feeAccruedLogs = await options.getLogs({
        eventAbi: abis.feeAccrued,
        targets: accountants,
        flatten: false,
        onlyArgs: false,
    });

    const timespan = options.toTimestamp - options.fromTimestamp;

    for (let i = 0; i < vaults.length; i++) {
        const totalSupply = totalSupplies[i];
        const decimal = decimals[i];
        const token = tokens[i];

        if (resolved[i].isHub) {
            if (!token) throw new Error(`nest-credit: base() failed on hub accountant ${accountants[i]}`);
            // ExchangeRateUpdated is the post-fee net rate, so booked fees sit on top of Assets Yields.
            for (const { args, transactionHash } of feeAccruedLogs[i]) {
                if (transactionHash.toLowerCase() === WAIVED_FEE_TX) continue;
                const label = Number(args.feeType) === 0 ? METRIC.MANAGEMENT_FEES : METRIC.PERFORMANCE_FEES;
                dailyFees.add(token, args.amount, label);
                dailyProtocolRevenue.add(token, args.amount, label);
            }
        }

        if (!totalSupply || !decimal || !token) continue;
        const vaultRateBase = Number(10 ** Number(decimal));

        for (const { oldRate, newRate } of exchangeRateUpdatedLogs[i]) {
            const rateChange = Number(newRate - oldRate);
            const supplySideYield = Number(totalSupply) * rateChange / vaultRateBase;

            dailyFees.add(token, supplySideYield, METRIC.ASSETS_YIELDS);
            dailySupplySideRevenue.add(token, supplySideYield, METRIC.ASSETS_YIELDS);
        }

        if (!resolved[i].isLegacy) continue;

        const accountantState = accountantStates[i];
        if (!accountantState) continue;

        const exchangeRate = Number(accountantState[3]);
        const managementFeeRate = Number(accountantState[9]);

        if (managementFeeRate > 0) {
            const totalDeposited = Number(totalSupply) * exchangeRate / vaultRateBase;
            const managementFee = totalDeposited * (managementFeeRate / FEE_RATE_BASE) * timespan / YEAR_IN_SECS;

            dailyFees.add(token, managementFee, METRIC.MANAGEMENT_FEES);
            dailyProtocolRevenue.add(token, managementFee, METRIC.MANAGEMENT_FEES);
        }
    }

    return {
        dailyFees,
        dailyRevenue: dailyProtocolRevenue,
        dailyProtocolRevenue,
        dailySupplySideRevenue,
    };
};

const breakdownMethodology = {
    Fees: {
        [METRIC.ASSETS_YIELDS]: "Yields generated from real-world asset strategies in Nest vaults.",
        [METRIC.MANAGEMENT_FEES]: "Annualized platform fees charged on total assets under management.",
        [METRIC.PERFORMANCE_FEES]: "Performance fees charged on vault gains above the high-water mark.",
    },
    Revenue: {
        [METRIC.MANAGEMENT_FEES]: "Platform fees collected by Nest Credit protocol.",
        [METRIC.PERFORMANCE_FEES]: "Performance fees collected by Nest Credit protocol.",
    },
    ProtocolRevenue: {
        [METRIC.MANAGEMENT_FEES]: "Platform fees collected by Nest Credit protocol.",
        [METRIC.PERFORMANCE_FEES]: "Performance fees collected by Nest Credit protocol.",
    },
    SupplySideRevenue: {
        [METRIC.ASSETS_YIELDS]: "Yields distributed to vault depositors after protocol fees.",
    },
};

// https://docs.nest.credit
const methodology = {
    Fees: "Total yields generated from real-world asset strategies in Nest vaults, including management and performance fees.",
    Revenue: "Management and performance fees collected by Nest Credit protocol.",
    ProtocolRevenue: "Management and performance fees collected by Nest Credit protocol.",
    SupplySideRevenue: "Yields distributed to vault depositors after protocol fees.",
};

const adapter: Adapter = {
    version: 2,
    prefetch,
    fetch,
    pullHourly: true,
    methodology,
    breakdownMethodology,
    adapter: chainConfig,
    doublecounted: true,
    allowNegativeValue: true, // vault share price can fall when NAV drops or accrued fees exceed the period gain
};

export default adapter;
