import { Balances } from '@defillama/sdk';
import { Dependencies, FetchOptions, SimpleAdapter } from '../../adapters/types';
import { CHAIN } from '../../helpers/chains';
import { queryDuneSql } from '../../helpers/dune';

export async function oreHelperCountSolBalanceDiff(options: FetchOptions, target: string): Promise<Balances> {
  // Query for ORE protocol revenue
  const duneQueryString = `
      SELECT
        SUM(CASE WHEN post_balance > pre_balance THEN (post_balance - pre_balance) / 1e9 ELSE 0 END) AS total_sol_inbound
      FROM solana.account_activity
      WHERE
        address = '${target}'
        AND block_time >= from_unixtime(${options.startTimestamp})
        AND block_time < from_unixtime(${options.endTimestamp})
        AND tx_success = true
  `;

  const results = await queryDuneSql(options, duneQueryString);
  
  const dailyFees = options.createBalances();
  if (results.length > 0) {
    const revenue = results[0].total_sol_inbound || 0;
    dailyFees.addCGToken("solana",revenue);
  }
  
  return dailyFees;
}

// regolith-labs/ore program/src/reset.rs sends every round's 1% admin fee to ADMIN_FEE_COLLECTOR (api/src/consts.rs).
const ADMIN_FEE_COLLECTOR = 'DyB4Kv6V613gp2LWQTq1dwDYHGKuUEoDHnCouGUtxFiX';
// Before that, reset.rs sent it to config.fee_collector, this wallet, up to and including 2025-11-04.
const OLD_FEE_COLLECTOR = 'tHCCE3KWKx8i8cDjX2DQ3Z7EMJkScAVwkfxdWz8SqgP';
const OLD_FEE_COLLECTOR_END = 1762300800; // 2025-11-05 00:00 UTC
// The old collector sent 19.156116262 SOL of admin fees it had already received to the new one at 2025-11-04 16:58:07 UTC
// (tx 56Un3GugrVhqeGMqFS8fHQoxA4w1EeXTKmisndp6CfNmtKxu2ZUdntnLFcvHWr6RkrMDPMcPdYpyknEDPAXaTvGN), so it is taken off once.
const FORWARDED_TIME = 1762275487;
const FORWARDED_SOL = 19.156116262;

const METRIC = {
  ROUND_PROTOCOL_FEES: 'Round Protocol Fees',
  ROUND_ADMIN_FEES: 'Round Admin Fees',
  PROTOCOL_FEES_TO_PROTOCOL: 'Round Protocol Fees To Protocol',
  ADMIN_FEES_TO_FEE_COLLECTOR: 'Round Admin Fees To Fee Collector',
  PROTOCOL_FEES_TO_HOLDERS: 'Round Protocol Fees To ORE Buyback And Stakers',
};

const fetch: any = async (options: FetchOptions) => {
  const treasuryFees = await oreHelperCountSolBalanceDiff(options, '45db2FSR4mcXdSVVZbKbwojU6uYDpMyhpEi7cC8nHaWG')
  const adminFees = await oreHelperCountSolBalanceDiff(options, ADMIN_FEE_COLLECTOR)
  if (options.startTimestamp < OLD_FEE_COLLECTOR_END)
    adminFees.addBalances(await oreHelperCountSolBalanceDiff(options, OLD_FEE_COLLECTOR))
  if (options.startTimestamp <= FORWARDED_TIME && FORWARDED_TIME < options.endTimestamp)
    adminFees.addCGToken('solana', -FORWARDED_SOL)

  const dailyFees = options.createBalances();
  dailyFees.addBalances(treasuryFees, METRIC.ROUND_PROTOCOL_FEES);
  dailyFees.addBalances(adminFees, METRIC.ROUND_ADMIN_FEES);

  const dailyProtocolRevenue = treasuryFees.clone(0.01, METRIC.PROTOCOL_FEES_TO_PROTOCOL);
  dailyProtocolRevenue.addBalances(adminFees, METRIC.ADMIN_FEES_TO_FEE_COLLECTOR);
  const dailyHoldersRevenue = treasuryFees.clone(0.99, METRIC.PROTOCOL_FEES_TO_HOLDERS);

  return { dailyFees, dailyRevenue: dailyFees, dailyProtocolRevenue: dailyProtocolRevenue, dailyHoldersRevenue: dailyHoldersRevenue };
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.SOLANA],
  start: '2025-10-19',
  dependencies: [Dependencies.DUNE],
  methodology: {
    Fees: 'SOL taken from every ORE round at reset: the protocol fee (10% of the SOL deployed on losing squares, after the admin fee) sent to the treasury 45db2FSR4mcXdSVVZbKbwojU6uYDpMyhpEi7cC8nHaWG, and the 1% admin fee on all SOL deployed sent to the admin fee collector DyB4Kv6V613gp2LWQTq1dwDYHGKuUEoDHnCouGUtxFiX (tHCCE3KWKx8i8cDjX2DQ3Z7EMJkScAVwkfxdWz8SqgP up to 2025-11-04). The SOL the old collector passed to the new one on 2025-11-04 is counted once.',
    Revenue: 'All SOL sent to the treasury and to the admin fee collector is revenue.',
    ProtocolRevenue: 'The 1% admin fee sent to the admin fee collector, plus 1% of the SOL sent to the treasury.',
    HoldersRevenue: '99% of the SOL sent to the treasury, which is used to buyback and burn ORE and distributed to ORE stakers.',
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.ROUND_PROTOCOL_FEES]: 'Protocol fee taken from every round at reset (10% of the SOL deployed on losing squares, after the admin fee), sent to the treasury 45db2FSR4mcXdSVVZbKbwojU6uYDpMyhpEi7cC8nHaWG.',
      [METRIC.ROUND_ADMIN_FEES]: '1% admin fee on all SOL deployed in every round, sent at reset to the admin fee collector DyB4Kv6V613gp2LWQTq1dwDYHGKuUEoDHnCouGUtxFiX (tHCCE3KWKx8i8cDjX2DQ3Z7EMJkScAVwkfxdWz8SqgP up to 2025-11-04). The SOL the old collector passed to the new one on 2025-11-04 is counted once.',
    },
    Revenue: {
      [METRIC.ROUND_PROTOCOL_FEES]: 'Protocol fee sent to the treasury at every round reset.',
      [METRIC.ROUND_ADMIN_FEES]: '1% admin fee sent to the admin fee collector at every round reset.',
    },
    ProtocolRevenue: {
      [METRIC.PROTOCOL_FEES_TO_PROTOCOL]: '1% of the protocol fee sent to the treasury.',
      [METRIC.ADMIN_FEES_TO_FEE_COLLECTOR]: 'The 1% admin fee sent to the admin fee collector.',
    },
    HoldersRevenue: {
      [METRIC.PROTOCOL_FEES_TO_HOLDERS]: '99% of the protocol fee sent to the treasury, used to buyback and burn ORE and distributed to ORE stakers.',
    },
  },
};

export default adapter;
