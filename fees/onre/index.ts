import fetchURL from "../../utils/fetchURL";
import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { queryAllium } from "../../helpers/allium";

const NAV_API = "https://core.api.onre.finance/data/nav";

interface NAVEntry {
    net_asset_value_date: string;
    net_asset_value: string;
    assets_under_management: string | null;
    circulating_supply: string | null;
}

const formatUTCDate = (ts: number): string => {
    return new Intl.DateTimeFormat('en-US', {
        timeZone: 'UTC',
        month: '2-digit',
        day: '2-digit',
        year: 'numeric'
    }).format(ts * 1000);
};

const ONYC_TOKEN_MINT = '5Y8NV33Vv7WbnLfq3zBcKSdYPrk7g2KoiQoe7M2tcxp5';
// On each redemption and PropAMM sell the OnRe program burns the net ONyc from its redemption vault and moves the fee
// from that vault to a fee account (programs/onreapp/src/instructions/redemption/redemption_utils.rs, prop_amm/sell.rs).
// Burns from other accounts, such as the multisig's own inventory burns through Squads, pay no fee.
const REDEMPTION_VAULT = 'CYTD1vpREHZ8eN2PS93jyrbuUkbKUv3dqbfgkzNEXMaV';
const FEE_ACCOUNTS = [
    '8zsURyRCuAA79C9fjjFaJh7QS3XWP2MKXyWaXPNyYSTJ', // multisig ONyc account, fee receiver until the 2026-08-27 program upgrade
    '9Rz6BnrAUgr4DbwaFUeZCRTZy9W7BZMfyWRHkARn3EfF', // RedemptionFee vault
    '7Yo3hoMZoPJKV4k29dE8BNQbatN8URoW4zDJHo3KxZkv', // PropAmmSellFee vault
];

const fetch = async (options: FetchOptions) => {
    const response = await fetchURL(NAV_API);
    const navData: NAVEntry[] = response.data;

    const todayDateString = formatUTCDate(options.startOfDay);
    const yesterdayDateString = formatUTCDate(options.startOfDay - 86400);
    const todaysData = navData.find((e) => e.net_asset_value_date === todayDateString);
    const yesterdaysData = navData.find((e) => e.net_asset_value_date === yesterdayDateString);

    if (!todaysData || !yesterdaysData || !todaysData.circulating_supply) {
        throw new Error(`No data found for ${options.dateString}`);
    }

    const todaysNAV = parseFloat(todaysData.net_asset_value);
    const yesterdaysNAV = parseFloat(yesterdaysData.net_asset_value);
    const circulatingSupply = parseFloat(todaysData.circulating_supply);

    const dailyFees = options.createBalances();
    const dailyRevenue = options.createBalances();
    const dailySupplySideRevenue = options.createBalances();

    dailyFees.addUSDValue(circulatingSupply * (todaysNAV - yesterdaysNAV), METRIC.ASSETS_YIELDS);
    dailySupplySideRevenue.addUSDValue(circulatingSupply * (todaysNAV - yesterdaysNAV), METRIC.ASSETS_YIELDS);

    const query = `
        SELECT
            COALESCE(SUM(raw_amount), 0) AS onyc_redeem_fees
        FROM solana.assets.transfers
        WHERE type IN ('transfer', 'transferChecked')
            AND mint = '${ONYC_TOKEN_MINT}'
            AND token_acc_from = '${REDEMPTION_VAULT}'
            AND token_acc_to IN ('${FEE_ACCOUNTS.join("', '")}')
            AND block_timestamp >= TO_TIMESTAMP_NTZ(${options.startTimestamp})
            AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp})
    `;

    const queryResult = await queryAllium(query);

    dailyFees.add(ONYC_TOKEN_MINT, queryResult[0].onyc_redeem_fees, METRIC.MINT_REDEEM_FEES);
    dailyRevenue.add(ONYC_TOKEN_MINT, queryResult[0].onyc_redeem_fees, METRIC.MINT_REDEEM_FEES);

    return {
        dailyFees: dailyFees,
        dailySupplySideRevenue,
        dailyRevenue,
        dailyProtocolRevenue: dailyRevenue,
    };
};

const methodology = {
    Fees: "Includes yield accrued to ONyc token holders as the NAV increases daily and the redemption fees in ONyc that the OnRe program moves to its fee accounts on each redemption and PropAMM sell.",
    SupplySideRevenue: "Yield accrued to ONyc token holders as the NAV increases daily.",
    Revenue: "Redemption fees in ONyc that the OnRe program moves to its fee accounts on each redemption and PropAMM sell.",
    ProtocolRevenue: "Redemption fees in ONyc that the OnRe program moves to its fee accounts on each redemption and PropAMM sell.",
};

const breakdownMethodology = {
    Fees: {
        [METRIC.MINT_REDEEM_FEES]: "Redemption fees in ONyc that the OnRe program moves to its fee accounts on each redemption and PropAMM sell.",
        [METRIC.ASSETS_YIELDS]: "Yield accrued to ONyc token holders as the NAV increases daily.",
    },
    Revenue: {
        [METRIC.MINT_REDEEM_FEES]: "Redemption fees in ONyc that the OnRe program moves to its fee accounts on each redemption and PropAMM sell.",
    },
    ProtocolRevenue: {
        [METRIC.MINT_REDEEM_FEES]: "Redemption fees in ONyc that the OnRe program moves to its fee accounts on each redemption and PropAMM sell.",
    },
    SupplySideRevenue: {
        [METRIC.ASSETS_YIELDS]: "Yield accrued to ONyc token holders as the NAV increases daily.",
    },
};

const adapter: SimpleAdapter = {
    version: 1,
    fetch,
    methodology,
    breakdownMethodology,
    chains: [CHAIN.SOLANA],
    dependencies: [Dependencies.ALLIUM],
    start: "2025-06-04",
    isExpensiveAdapter: true,
    allowNegativeValue: true,
};

export default adapter;
