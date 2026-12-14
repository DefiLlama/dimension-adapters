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
  total_launchpad_trading_fees: number;
  total_other_claimer_trading_fees: number;
}

// Believe's fee claimer on its 25/50/70% creator-share configs; on its 0% configs the fee claimer is the pool's
// own creator, so the partner share there is the creator's
const BELIEVE_FEE_CLAIMER = '9supzj2Nbnjut3r9UFfWE2RiuAenQMoYaNtZXmmtm5oC'

const fetch = async (options: FetchOptions) => {
  const query = getSqlFromFile('helpers/queries/dbc.sql', {
    tx_signer: '5qWya6UjwWnGVhdSBL3hyZ7B45jbk6Byt1hwd7ohEGXE',
    partner_fee_claimer: BELIEVE_FEE_CLAIMER,
    start: options.startTimestamp,
    end: options.endTimestamp
  })

  const data: IData[] = await queryDuneSql(options, query)

  const dailyFees = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();

  data.forEach(row => {
    for (const key of ['total_launchpad_trading_fees', 'total_other_claimer_trading_fees'] as const)
      if (row[key] === null || row[key] === undefined) throw new Error(`missing ${key}`)
    // the trading fee is split by the config's creator_trading_fee_percentage: the partner share goes to the config's
    // fee claimer, the creator share to the pool's creator. Believe keeps only the shares its own wallets claim
    const believeTradingFees = Number(row.total_launchpad_trading_fees)
    const otherClaimerTradingFees = Number(row.total_other_claimer_trading_fees)
    const creatorTradingFees = Number(row.total_trading_fees) - believeTradingFees - otherClaimerTradingFees
    dailyFees.add(row.quote_mint, Number(row.total_trading_fees), METRIC.TRADING_FEES);
    dailyFees.add(row.quote_mint, Number(row.total_protocol_fees), METRIC.PROTOCOL_FEES);
    dailyFees.add(row.quote_mint, Number(row.total_referral_fees), 'Referral fees');

    dailyProtocolRevenue.add(row.quote_mint, believeTradingFees, METRIC.TRADING_FEES);

    dailySupplySideRevenue.add(row.quote_mint, Number(row.total_referral_fees), 'Referral fees');
    dailySupplySideRevenue.add(row.quote_mint, creatorTradingFees, 'Trading Fees To Token Creators');
    dailySupplySideRevenue.add(row.quote_mint, otherClaimerTradingFees, 'Trading Fees To Other Fee Claimers');
    // DBC protocol fee (20% of the swap fee, less the referral cut): accrues to the pool's protocol fee bucket,
    // claimed by Meteora's protocol fee authority, not by Believe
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
    [METRIC.TRADING_FEES]: "Trading fees charged on each trade on Believe's bonding curves, split between the config's fee claimer and the token's creator",
    [METRIC.PROTOCOL_FEES]: "Meteora Dynamic Bonding Curve's protocol fee on each trade, 20% of the swap fee less the referral cut",
    'Referral fees': 'Fees paid to referrers who bring users to the platform, used as trading rebates or incentives',
  },
  Revenue: {
    [METRIC.TRADING_FEES]: "Believe's share of the trading fee: the partner share on configs whose fee claimer is Believe's launcher or fee wallet rather than another wallet such as the pool's creator, and the creator share on pools Believe's launcher or fee wallet created",
  },
  ProtocolRevenue: {
    [METRIC.TRADING_FEES]: "Believe's share of the trading fee: the partner share on configs whose fee claimer is Believe's launcher or fee wallet rather than another wallet such as the pool's creator, and the creator share on pools Believe's launcher or fee wallet created",
  },
  SupplySideRevenue: {
    'Referral fees': 'Fees distributed to referrers as incentives for user acquisition',
    'Trading Fees To Token Creators': "The creator's share of the trading fee set by the pool's config, and the whole partner share on configs whose fee claimer is the pool's own creator",
    'Trading Fees To Other Fee Claimers': "The partner share of the trading fee on configs whose fee claimer is neither Believe nor the pool's creator",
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
    Fees: "Trading fees paid by users.",
    Revenue: "Believe's share of the trading fee on its bonding curves: the partner share on configs whose fee claimer is Believe's launcher or fee wallet rather than another wallet such as the pool's creator, and the creator share on pools Believe's launcher or fee wallet created. Where a config's fee claimer is the pool's creator, as on Believe's 0% creator-share configs, the creator gets the whole trading fee and none of it is Revenue.",
    ProtocolRevenue: "Believe's share of the trading fee on its bonding curves: the partner share on configs whose fee claimer is Believe's launcher or fee wallet rather than another wallet such as the pool's creator, and the creator share on pools Believe's launcher or fee wallet created. All of it is kept by Believe.",
    SupplySideRevenue: "Referral fees, the trading fee paid to token creators (their creator share, and the whole partner share where the config's fee claimer is the pool's creator) and to fee claimers outside Believe, and the Meteora Dynamic Bonding Curve protocol fee, which Meteora collects.",
  },
  breakdownMethodology,
}

export default adapter
