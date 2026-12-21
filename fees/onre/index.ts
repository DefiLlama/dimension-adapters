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
const PROP_AMM_SELL_FEE_VAULT = '7Yo3hoMZoPJKV4k29dE8BNQbatN8URoW4zDJHo3KxZkv';
const FEE_ACCOUNTS = [
    '8zsURyRCuAA79C9fjjFaJh7QS3XWP2MKXyWaXPNyYSTJ', // multisig ONyc account, fee receiver until the 2026-08-27 program upgrade
    '9Rz6BnrAUgr4DbwaFUeZCRTZy9W7BZMfyWRHkARn3EfF', // RedemptionFee vault
    PROP_AMM_SELL_FEE_VAULT,
];
// A PropAMM sell pays net ONyc x the day's NAV less a pricing-curve discount (prop_amm/pricing.rs); the discount stays in the vault's USDG
const REDEMPTION_VAULT_AUTHORITY = 'Df2s8BbohRw8rF8PSGGiaCNXPMgeiCU4thzarELbV8oF';
const REDEMPTION_VAULT_USDG = '2XgTjcME2M18RgUzoJfaXbAeM5VGiigYCzYBegUSAGZC';
const REDEMPTION_CURVE_FEES = 'Redemption Curve Fees';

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

    // ONyc has 9 decimals and USDG 6; the curve discount per sell is capped at zero
    const query = `
        WITH vault_moves AS (
            SELECT
                txn_id,
                SUM(IFF(mint = '${ONYC_TOKEN_MINT}' AND type IN ('transfer', 'transferChecked') AND token_acc_from = '${REDEMPTION_VAULT}'
                    AND token_acc_to IN ('${FEE_ACCOUNTS.join("', '")}'), raw_amount, 0)) AS onyc_fee,
                SUM(IFF(mint = '${ONYC_TOKEN_MINT}' AND type IN ('transfer', 'transferChecked') AND token_acc_from = '${REDEMPTION_VAULT}'
                    AND token_acc_to = '${PROP_AMM_SELL_FEE_VAULT}', 1, 0)) AS prop_amm_sells,
                SUM(IFF(mint = '${ONYC_TOKEN_MINT}' AND type IN ('burn', 'burnChecked') AND from_address = '${REDEMPTION_VAULT_AUTHORITY}', raw_amount, 0)) AS onyc_burned,
                SUM(IFF(type IN ('transfer', 'transferChecked') AND token_acc_from = '${REDEMPTION_VAULT_USDG}', raw_amount, 0)) AS usdg_paid
            FROM solana.assets.transfers
            WHERE (token_acc_from IN ('${REDEMPTION_VAULT}', '${REDEMPTION_VAULT_USDG}') OR from_address = '${REDEMPTION_VAULT_AUTHORITY}')
                AND block_timestamp >= TO_TIMESTAMP_NTZ(${options.startTimestamp})
                AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp})
            GROUP BY txn_id
        )
        SELECT
            COALESCE(SUM(onyc_fee), 0) AS onyc_redeem_fees,
            COALESCE(SUM(IFF(prop_amm_sells > 0 AND usdg_paid > 0,
                GREATEST(onyc_burned / 1e9 * ${todaysNAV} - usdg_paid / 1e6, 0), 0)), 0) AS curve_fees_usd
        FROM vault_moves
    `;

    const queryResult = await queryAllium(query);

    dailyFees.add(ONYC_TOKEN_MINT, queryResult[0].onyc_redeem_fees, METRIC.MINT_REDEEM_FEES);
    dailyRevenue.add(ONYC_TOKEN_MINT, queryResult[0].onyc_redeem_fees, METRIC.MINT_REDEEM_FEES);
    dailyFees.addUSDValue(Number(queryResult[0].curve_fees_usd), REDEMPTION_CURVE_FEES);
    dailyRevenue.addUSDValue(Number(queryResult[0].curve_fees_usd), REDEMPTION_CURVE_FEES);

    return {
        dailyFees: dailyFees,
        dailySupplySideRevenue,
        dailyRevenue,
        dailyProtocolRevenue: dailyRevenue,
    };
};

const methodology = {
    Fees: "Includes yield accrued to ONyc token holders as the NAV increases daily, the redemption fees in ONyc that the OnRe program moves to its fee accounts on each redemption and PropAMM sell, and the discount OnRe's pricing curve takes off the USDG paid out on each PropAMM sell.",
    SupplySideRevenue: "Yield accrued to ONyc token holders as the NAV increases daily.",
    Revenue: "Redemption fees in ONyc that the OnRe program moves to its fee accounts on each redemption and PropAMM sell, and the discount OnRe's pricing curve takes off the USDG paid out on each PropAMM sell, which stays in OnRe's redemption vault.",
    ProtocolRevenue: "Redemption fees in ONyc that the OnRe program moves to its fee accounts on each redemption and PropAMM sell, and the discount OnRe's pricing curve takes off the USDG paid out on each PropAMM sell, which stays in OnRe's redemption vault.",
};

const breakdownMethodology = {
    Fees: {
        [METRIC.MINT_REDEEM_FEES]: "Redemption fees in ONyc that the OnRe program moves to its fee accounts on each redemption and PropAMM sell.",
        [REDEMPTION_CURVE_FEES]: "On each PropAMM sell, the discount OnRe's pricing curve takes off the USDG payout: the ONyc burned times that day's NAV, less the USDG the redemption vault pays out, which stays in the vault.",
        [METRIC.ASSETS_YIELDS]: "Yield accrued to ONyc token holders as the NAV increases daily.",
    },
    Revenue: {
        [METRIC.MINT_REDEEM_FEES]: "Redemption fees in ONyc that the OnRe program moves to its fee accounts on each redemption and PropAMM sell.",
        [REDEMPTION_CURVE_FEES]: "On each PropAMM sell, the discount OnRe's pricing curve takes off the USDG payout: the ONyc burned times that day's NAV, less the USDG the redemption vault pays out, which stays in the vault.",
    },
    ProtocolRevenue: {
        [METRIC.MINT_REDEEM_FEES]: "Redemption fees in ONyc that the OnRe program moves to its fee accounts on each redemption and PropAMM sell.",
        [REDEMPTION_CURVE_FEES]: "On each PropAMM sell, the discount OnRe's pricing curve takes off the USDG payout: the ONyc burned times that day's NAV, less the USDG the redemption vault pays out, which stays in the vault.",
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
