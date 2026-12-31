import { Dependencies, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { getSqlFromFile, queryDuneSql } from "../../helpers/dune";
import { FetchOptions } from "../../adapters/types";
import { METRIC } from "../../helpers/metrics";

interface IData {
  quote_mint: string;
  creator_fee_pct: number;
  total_trading_fees: number;
  total_protocol_fees: number;
  total_referral_fees: number;
}

// 0%/100% creator-share configs pay the whole trading fee to creator wallets Believe holds; Believe's published split for those tokens is 50/50
const believeShareOfTradingFee = (creatorFeePct: number) =>
  creatorFeePct === 0 || creatorFeePct === 100 ? 0.5 : (100 - creatorFeePct) / 100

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
    const tradingFees = Number(row.total_trading_fees)
    const believeTradingFees = tradingFees * believeShareOfTradingFee(Number(row.creator_fee_pct))

    dailyFees.add(row.quote_mint, tradingFees, METRIC.TRADING_FEES);
    dailyFees.add(row.quote_mint, Number(row.total_protocol_fees), METRIC.PROTOCOL_FEES);
    dailyFees.add(row.quote_mint, Number(row.total_referral_fees), 'Referral fees');

    dailyProtocolRevenue.add(row.quote_mint, believeTradingFees, METRIC.TRADING_FEES);

    dailySupplySideRevenue.add(row.quote_mint, tradingFees - believeTradingFees, 'Trading Fees To Token Creators');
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
    [METRIC.TRADING_FEES]: "Believe's share of the trading fee: 50% on tokens launched under its original 50/50 split, 30% on tokens launched from June 2025",
  },
  ProtocolRevenue: {
    [METRIC.TRADING_FEES]: "Believe's share of the trading fee: 50% on tokens launched under its original 50/50 split, 30% on tokens launched from June 2025",
  },
  SupplySideRevenue: {
    'Trading Fees To Token Creators': "The token creator's share of the trading fee: 50% on tokens launched under Believe's original split, 70% on tokens launched from June 2025",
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
    Revenue: "Believe's share of the bonding-curve trading fee, 50% on tokens launched before June 2025 and 30% on tokens launched after; excludes the creators' share, referral fees and Meteora's protocol fee.",
    ProtocolRevenue: "Believe's share of the bonding-curve trading fee, 50% on tokens launched before June 2025 and 30% on tokens launched after, all kept by Believe.",
    SupplySideRevenue: "The token creators' share of the trading fee (50% before June 2025, 70% after), referral fees, and the Meteora Dynamic Bonding Curve protocol fee, which Meteora collects.",
  },
  breakdownMethodology,
}

export default adapter
