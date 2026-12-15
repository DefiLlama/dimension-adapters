import { Dependencies, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { getSqlFromFile, queryDuneSql } from "../helpers/dune";
import { FetchOptions } from "../adapters/types";

interface IData {
    quote_mint: string;
    total_volume: number;
    total_trading_fees: number;
    total_protocol_fees: number;
    total_referral_fees: number;
}

const fetch = async (options: FetchOptions) => {
    const query = getSqlFromFile('helpers/queries/dbc.sql', {
        tx_signer: '7rtiKSUDLBm59b1SBmD9oajcP8xE64vAGSMbAN5CXy1q',
        partner_fee_claimer: '', // no separate partner fee wallet; total_launchpad_trading_fees is not read here
        start: options.startTimestamp,
        end: options.endTimestamp
    })
    const data: IData[] = await queryDuneSql(options, query)
    const dailyFees = options.createBalances();
    const dailySupplySideRevenue = options.createBalances();
    const dailyProtocolRevenue = options.createBalances();
    data.forEach(row => {
        dailyFees.add(row.quote_mint, Number(row.total_trading_fees), 'Trading Fees');
        dailyFees.add(row.quote_mint, Number(row.total_protocol_fees), 'Protocol Fees');
        dailyFees.add(row.quote_mint, Number(row.total_referral_fees), 'Referral Fees');
        dailySupplySideRevenue.add(row.quote_mint, Number(row.total_referral_fees), 'Referral Fees');
        // DBC protocol fee (20% of the swap fee, less the referral cut): accrues to the pool's protocol fee bucket,
        // claimed by Meteora's protocol fee authority, not by Moonshot
        dailySupplySideRevenue.add(row.quote_mint, Number(row.total_protocol_fees), 'Protocol Fees To Meteora');
        // the pools' creator 14Zmvq... (Moonshot) passes half of each trading fee it claims to the token's creator and keeps the
        // other half (in wallet 5wkyL2FL..., later 8uYm95om...); a few claims pay the token's creator less or nothing
        const moonshotTradingFees = Number(row.total_trading_fees) / 2
        dailySupplySideRevenue.add(row.quote_mint, Number(row.total_trading_fees) - moonshotTradingFees, 'Trading Fees To Token Creators');
        dailyProtocolRevenue.add(row.quote_mint, moonshotTradingFees, 'Trading Fees');
    });

    return {
        dailyFees,
        dailyUserFees: dailyFees,
        dailySupplySideRevenue,
        dailyRevenue: dailyProtocolRevenue,
        dailyProtocolRevenue,
    };
};


const adapter: SimpleAdapter = {
    version: 1,
    fetch,
    chains: [CHAIN.SOLANA],
    start: '2025-06-26',
    dependencies: [Dependencies.DUNE],
    isExpensiveAdapter: true,
    doublecounted: true, // Moonshot Create pools are Meteora DBC curves, also counted on Meteora DBC's listing
    methodology: {
        Fees: "All fees collected from token trading on Moonshot, including trading fees, protocol fees, and referral fees.",
        SupplySideRevenue: "Referral fees distributed to referrers, half of the bonding-curve trading fee, which Moonshot pays to each token's creator, and the Meteora Dynamic Bonding Curve protocol fee, which Meteora collects.",
        Revenue: "Half of the trading fee on Moonshot's bonding curves, which Moonshot keeps after paying the other half to the token's creator.",
        ProtocolRevenue: "Half of the trading fee on Moonshot's bonding curves, which Moonshot keeps after paying the other half to the token's creator. All of it is kept by Moonshot.",
    },
    breakdownMethodology: {
        Fees: {
            'Trading Fees': "Fees charged on each token trade, paid to Moonshot as the pools' creator, which passes half to the token's creator",
            'Protocol Fees': "Meteora Dynamic Bonding Curve's protocol fee on each trade, 20% of the swap fee less the referral cut",
            'Referral Fees': 'Fees distributed to referrers who brought users to the platform',
        },
        Revenue: {
            'Trading Fees': "Moonshot's half of the trading fee charged on each token trade",
        },
        ProtocolRevenue: {
            'Trading Fees': "Moonshot's half of the trading fee charged on each token trade",
        },
        SupplySideRevenue: {
            'Referral Fees': 'Fees distributed to referrers who brought users to the platform',
            'Trading Fees To Token Creators': "The half of the trading fee Moonshot pays to the creator of the token traded",
            'Protocol Fees To Meteora': "Meteora Dynamic Bonding Curve's protocol fee on each trade, claimed by Meteora",
        },
    }
}

export default adapter
