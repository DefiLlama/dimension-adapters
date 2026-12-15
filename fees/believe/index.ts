import { Dependencies, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { getSqlFromFile, queryDuneSql } from "../../helpers/dune";
import { FetchOptions } from "../../adapters/types";
import { METRIC } from "../../helpers/metrics";

interface IData {
  quote_mint: string;
  total_volume: number;
  total_trading_fees: number;
  total_protocol_fees: number;
  total_referral_fees: number;
}

const fetch = async (options: FetchOptions) => {
  const query = getSqlFromFile('helpers/queries/dbc.sql', {
    tx_signer: '5qWya6UjwWnGVhdSBL3hyZ7B45jbk6Byt1hwd7ohEGXE',
    start: options.startTimestamp,
    end: options.endTimestamp
  })

  const data: IData[] = await queryDuneSql(options, query)

  const dailyFees = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();

  data.forEach(row => {
    dailyFees.add(row.quote_mint, Number(row.total_trading_fees), METRIC.TRADING_FEES);
    dailyFees.add(row.quote_mint, Number(row.total_protocol_fees), METRIC.PROTOCOL_FEES);
    dailyFees.add(row.quote_mint, Number(row.total_referral_fees), 'Referral fees');

    dailyProtocolRevenue.add(row.quote_mint, Number(row.total_trading_fees), METRIC.TRADING_FEES);

    dailySupplySideRevenue.add(row.quote_mint, Number(row.total_referral_fees), 'Referral fees');
    dailySupplySideRevenue.add(row.quote_mint, Number(row.total_protocol_fees), 'Protocol Fees To Meteora');
  });

  return {
    dailyFees,
    dailyUserFees: dailyFees,
    dailyRevenue: dailyProtocolRevenue,
    dailyProtocolRevenue,
    dailySupplySideRevenue,
  };
};


const breakdownMethodology = {
  Fees: {
    [METRIC.TRADING_FEES]: "Trading fee charged on each trade on Believe's bonding curves",
    [METRIC.PROTOCOL_FEES]: "Meteora Dynamic Bonding Curve's protocol fee on each trade, 20% of the swap fee less the referral cut",
    'Referral fees': 'Fees paid to referrers who bring users to the platform, used as trading rebates or incentives',
  },
  Revenue: {
    [METRIC.TRADING_FEES]: "Trading fee on Believe's bonding curves, paid to Believe and to the creator wallets Believe manages",
  },
  ProtocolRevenue: {
    [METRIC.TRADING_FEES]: "Trading fee on Believe's bonding curves, paid to Believe and to the creator wallets Believe manages",
  },
  SupplySideRevenue: {
    'Referral fees': 'Fees distributed to referrers as incentives for user acquisition',
    'Protocol Fees To Meteora': "Meteora Dynamic Bonding Curve's protocol fee on each trade, claimed by Meteora",
  },
};

const adapter: SimpleAdapter = {
  version: 1,
  dependencies: [Dependencies.DUNE],
  fetch,
  chains: [CHAIN.SOLANA],
  start: '2025-04-27',
  isExpensiveAdapter: true,
  doublecounted: true, // Believe pools are Meteora DBC curves, also counted on Meteora DBC's listing
  methodology: {
    Fees: "Trading fees paid by users on Believe's bonding curves, including referral fees and Meteora's protocol fee.",
    Revenue: "The bonding-curve trading fee, paid to Believe and to the creator wallets Believe manages; excludes referral fees and Meteora's protocol fee.",
    ProtocolRevenue: "The bonding-curve trading fee, all sent to Believe and to the creator wallets Believe manages.",
    SupplySideRevenue: "Referral fees paid to referrers and the Meteora Dynamic Bonding Curve protocol fee, which Meteora collects.",
  },
  breakdownMethodology,
}

export default adapter
