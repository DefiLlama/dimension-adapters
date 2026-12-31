import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { getERC4626VaultsYield } from "../../helpers/erc4626";
import { METRIC } from "../../helpers/metrics";
import { addTokensReceived } from "../../helpers/token";

// https://docs.multipli.fi/yield-mechanism/yield-mechanics-for-xtokens/multipli-vault-deployed-addresses
const chainConfig: Record<string, { vaults: string[]; start: string }> = {
    [CHAIN.ETHEREUM]: {
        vaults: [
            "0x133229E0AdFf22c6F1AD287D199ea09d35E4427B", // xUSDC
            "0x3f453133ea14550B883805672B2871B0Ac295462", // xUSDT
            "0xeA1EF816ddfA86a8E9690423C88C1512c01d1799", // xWBTC
        ],
        start: "2026-07-07",
    },
    [CHAIN.BSC]: {
        vaults: [
            "0x468e0dAbd55772775A9cD4c39fB0d4586B8aEdAe", // xUSDC
            "0xdA0dF997CE0253e979a1E892a0468DBf45A3Dcb8", // xUSDT
            "0x41DbD2BaC7F0dd7A3F0De5329eCb57c9afE14C5C", // xWBTC
        ],
        start: "2026-07-07",
    },
    [CHAIN.AVAX]: {
        vaults: [
            "0xCF0Eb4ac018C06a16ED5c63484823C7805e7599D", // xUSDC
            "0x468BbabAEf852C134b584382C0fef83F2954Cd5c", // xBTC.b
        ],
        start: "2025-07-18",
    },
};

const fetch = async (options: FetchOptions) => {
    const { vaults } = chainConfig[options.chain];

    const vaultYield = await getERC4626VaultsYield({ options, vaults });

    const assets = await options.api.multiCall({ abi: "address:asset", calls: vaults, permitFailure: true });
    const feeRecipient = await options.api.call({ abi: "address:getFeeRecipient", target: vaults[0] });
    const withdrawalFees = await addTokensReceived({ options, tokens: assets.filter(Boolean), target: feeRecipient, fromAdddesses: vaults });

    const dailyFees = options.createBalances();
    dailyFees.addBalances(vaultYield, METRIC.ASSETS_YIELDS);
    dailyFees.addBalances(withdrawalFees, METRIC.DEPOSIT_WITHDRAW_FEES);

    const dailyRevenue = options.createBalances();
    dailyRevenue.addBalances(withdrawalFees, METRIC.DEPOSIT_WITHDRAW_FEES);

    const dailySupplySideRevenue = options.createBalances();
    dailySupplySideRevenue.addBalances(vaultYield, METRIC.ASSETS_YIELDS);

    return {
        dailyFees,
        dailyRevenue,
        dailyProtocolRevenue: dailyRevenue,
        dailySupplySideRevenue,
    };
};

const methodology = {
    Fees: "Yield earned by depositors in Multipli's on-chain vaults, plus the fees users pay to withdraw. Excludes Multipli v1, whose yield is not published on-chain.",
    Revenue: "Fees users pay to withdraw from the vaults.",
    ProtocolRevenue: "All withdrawal fees go to Multipli.",
    SupplySideRevenue: "Yield earned by vault depositors.",
};

const breakdownMethodology = {
    Fees: {
        [METRIC.ASSETS_YIELDS]: "Growth in the value of vault shares, which Multipli updates on-chain as yield is earned.",
        [METRIC.DEPOSIT_WITHDRAW_FEES]: "Fees deducted from standard and instant withdrawals.",
    },
    Revenue: {
        [METRIC.DEPOSIT_WITHDRAW_FEES]: "Fees deducted from standard and instant withdrawals.",
    },
    ProtocolRevenue: {
        [METRIC.DEPOSIT_WITHDRAW_FEES]: "Fees deducted from standard and instant withdrawals.",
    },
    SupplySideRevenue: {
        [METRIC.ASSETS_YIELDS]: "Growth in the value of vault shares, which Multipli updates on-chain as yield is earned.",
    },
};

const adapter: SimpleAdapter = {
    version: 2,
    pullHourly: true,
    fetch,
    adapter: chainConfig,
    methodology,
    breakdownMethodology,
};

export default adapter;
