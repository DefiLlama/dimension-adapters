import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import * as sdk from "@defillama/sdk";

// BCAP moves between ZKsync Era and Ethereum by burn and mint, so each chain's totalSupply is counted once
const chainConfig: any = {
    [CHAIN.ERA]: {
        start: '2025-03-08',
        token: "0x57fD71a86522Dc06D6255537521886057c1772A3",
    },
    [CHAIN.ETHEREUM]: {
        start: '2026-07-08', // first mint, block 25490215
        token: "0x8347fffb3abeb2fae5c21b09e983bdefa1a047dc",
    },
};

const PRICE_FEED = "0x0eF2418216476Ab5264821070B8c24b6B458F796";
const TOKEN_DECIMALS = 2;
const REDSTONE_ORACLE_DECIMALS = 8;
const MANAGEMENT_FEE = 2.5 / 100;
const ONE_YEAR_IN_SECONDS = 365 * 24 * 60 * 60;

const priceFeedAbi = "function latestAnswer() view returns (int256)";

// NAV is read from the RedStone feed on ZKsync Era for every chain
async function prefetch(options: FetchOptions) {
    const eraApi = new sdk.ChainApi({ chain: CHAIN.ERA, timestamp: options.toTimestamp });
    await eraApi.getBlock();
    const priceAfter = await eraApi.call({ target: PRICE_FEED, abi: priceFeedAbi });
    return { currentPrice: priceAfter / 10 ** REDSTONE_ORACLE_DECIMALS };
}

async function fetch(options: FetchOptions) {
    const dailyFees = options.createBalances();

    const currentPrice = options.preFetchedResults.currentPrice;

    const totalSupply = await options.api.call({
        target: chainConfig[options.chain].token,
        abi: "function totalSupply() view returns (uint256)",
    });
    const totalSupplyAfterDecimals = totalSupply / 10 ** TOKEN_DECIMALS;

    const managementFeesForPeriod =
        currentPrice * totalSupplyAfterDecimals * MANAGEMENT_FEE * (options.toTimestamp - options.fromTimestamp) / ONE_YEAR_IN_SECONDS;

    dailyFees.addUSDValue(managementFeesForPeriod, 'Management Fees - BCAP');

    return {
        dailyFees,
        dailyRevenue: dailyFees,
        dailyProtocolRevenue: dailyFees,
    };
}

const methodology = {
    Fees: "Includes 2.5% management fees collected by the protocol",
    Revenue: "Includes 2.5% management fees collected by the protocol",
    ProtocolRevenue: "Includes 2.5% management fees collected by the protocol",
};

const breakdownMethodology = {
    Fees: {
        'Management Fees - BCAP': "2.5% management fees collected by the protocol",
    },
    Revenue: {
        'Management Fees - BCAP': "2.5% management fees collected by the protocol",
    },
    ProtocolRevenue: {
        'Management Fees - BCAP': "2.5% management fees collected by the protocol",
    },
};

const adapter: SimpleAdapter = {
    version: 1, //oracle price updates once a day
    pullHourly: false,
    prefetch,
    fetch,
    breakdownMethodology,
    methodology,
    adapter: chainConfig,
};

export default adapter;
