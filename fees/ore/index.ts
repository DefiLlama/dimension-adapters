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

const TREASURY = '45db2FSR4mcXdSVVZbKbwojU6uYDpMyhpEi7cC8nHaWG';
// ADMIN_FEE_COLLECTOR in regolith-labs/ore api/src/consts.rs, receives the 1% admin fee at every round reset
const ADMIN_FEE_COLLECTOR = 'DyB4Kv6V613gp2LWQTq1dwDYHGKuUEoDHnCouGUtxFiX';
// config.fee_collector, received the admin fee up to 2025-11-04
const OLD_FEE_COLLECTOR = 'tHCCE3KWKx8i8cDjX2DQ3Z7EMJkScAVwkfxdWz8SqgP';
// old collector forwarding admin fees it had already received to the new one
const COLLECTOR_TRANSFER_TX = '56Un3GugrVhqeGMqFS8fHQoxA4w1EeXTKmisndp6CfNmtKxu2ZUdntnLFcvHWr6RkrMDPMcPdYpyknEDPAXaTvGN';
// LIQ_PCT in program/src/wrap.rs: share of treasury SOL sent to the liq manager Ag3AkRaEbqu3yEVibhEQsgEAxoLrC2MyEcxSEXRxfCuu, by first full day live on chain
const LIQUIDITY_SHARE_FROM: [string, number][] = [
  ['2026-10-03', 0.15],
  ['2026-09-26', 0.10],
  ['2026-09-15', 0.05],
  ['2026-09-11', 0.02],
  ['2026-09-09', 0.01],
];

const METRIC = {
  ROUND_PROTOCOL_FEES: 'Round Protocol Fees',
  ROUND_ADMIN_FEES: 'Round Admin Fees',
  ADMIN_FEES_TO_FEE_COLLECTOR: 'Round Admin Fees To Fee Collector',
  PROTOCOL_FEES_TO_LIQUIDITY_MANAGER: 'Round Protocol Fees To Liquidity Manager',
  TOKEN_BUY_BACK: 'Token Buy Back',
};

const fetch: any = async (options: FetchOptions) => {
  const collectors = options.dateString <= '2025-11-04' ? [ADMIN_FEE_COLLECTOR, OLD_FEE_COLLECTOR] : [ADMIN_FEE_COLLECTOR];
  const rows = await queryDuneSql(options, `
    SELECT address, SUM(post_balance - pre_balance) / 1e9 AS sol_inbound
    FROM solana.account_activity
    WHERE address IN ('${[TREASURY, ...collectors].join("', '")}')
      AND post_balance > pre_balance
      AND tx_success = true
      AND tx_id != '${COLLECTOR_TRANSFER_TX}'
      AND TIME_RANGE
    GROUP BY address
  `);
  const inboundSol = (addresses: string[]) => rows.filter((row: any) => addresses.includes(row.address)).reduce((sum: number, row: any) => sum + row.sol_inbound, 0);

  const treasurySol = inboundSol([TREASURY]);
  if (!treasurySol) throw new Error(`No ORE treasury inflows on ${options.dateString}`);
  const adminFeeSol = inboundSol(collectors);
  const liquidityShare = LIQUIDITY_SHARE_FROM.find(([from]) => options.dateString >= from)?.[1] ?? 0;

  const dailyFees = options.createBalances();
  dailyFees.addCGToken('solana', treasurySol, METRIC.ROUND_PROTOCOL_FEES);
  dailyFees.addCGToken('solana', adminFeeSol, METRIC.ROUND_ADMIN_FEES);

  const dailyProtocolRevenue = options.createBalances();
  dailyProtocolRevenue.addCGToken('solana', adminFeeSol, METRIC.ADMIN_FEES_TO_FEE_COLLECTOR);
  dailyProtocolRevenue.addCGToken('solana', treasurySol * liquidityShare, METRIC.PROTOCOL_FEES_TO_LIQUIDITY_MANAGER);

  const dailyHoldersRevenue = options.createBalances();
  dailyHoldersRevenue.addCGToken('solana', treasurySol * (1 - liquidityShare), METRIC.TOKEN_BUY_BACK);

  return { dailyFees, dailyRevenue: dailyFees, dailyProtocolRevenue, dailyHoldersRevenue };
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.SOLANA],
  start: '2025-10-19',
  dependencies: [Dependencies.DUNE],
  methodology: {
    Fees: 'SOL taken from every ORE mining round at reset: the protocol fee (10% of the SOL deployed on losing squares, after the admin fee) sent to the treasury 45db2FSR4mcXdSVVZbKbwojU6uYDpMyhpEi7cC8nHaWG, and the 1% admin fee on all SOL deployed sent to the admin fee collector DyB4Kv6V613gp2LWQTq1dwDYHGKuUEoDHnCouGUtxFiX (tHCCE3KWKx8i8cDjX2DQ3Z7EMJkScAVwkfxdWz8SqgP up to 2025-11-04). SOL paid out to round winners is not counted.',
    Revenue: 'The protocol fee sent to the treasury and the 1% admin fee sent to the admin fee collector at every round reset.',
    ProtocolRevenue: 'The 1% admin fee sent to the admin fee collector, plus the share of treasury SOL the program sends to its liquidity manager Ag3AkRaEbqu3yEVibhEQsgEAxoLrC2MyEcxSEXRxfCuu (1% from 2026-09-09, rising to 15% from 2026-10-03).',
    HoldersRevenue: 'Treasury SOL not sent to the liquidity manager (all of it before 2026-09-09, 85% from 2026-10-03) is swapped to ORE: 90% of the bought ORE is burned and 10% is distributed to ORE stakers.',
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.ROUND_PROTOCOL_FEES]: 'Protocol fee taken from every round at reset (10% of the SOL deployed on losing squares, after the admin fee), sent to the treasury 45db2FSR4mcXdSVVZbKbwojU6uYDpMyhpEi7cC8nHaWG.',
      [METRIC.ROUND_ADMIN_FEES]: '1% admin fee on all SOL deployed in every round, sent at reset to the admin fee collector DyB4Kv6V613gp2LWQTq1dwDYHGKuUEoDHnCouGUtxFiX (tHCCE3KWKx8i8cDjX2DQ3Z7EMJkScAVwkfxdWz8SqgP up to 2025-11-04).',
    },
    Revenue: {
      [METRIC.ROUND_PROTOCOL_FEES]: 'Protocol fee sent to the treasury at every round reset.',
      [METRIC.ROUND_ADMIN_FEES]: '1% admin fee sent to the admin fee collector at every round reset.',
    },
    ProtocolRevenue: {
      [METRIC.ADMIN_FEES_TO_FEE_COLLECTOR]: 'The 1% admin fee sent to the admin fee collector.',
      [METRIC.PROTOCOL_FEES_TO_LIQUIDITY_MANAGER]: 'Share of treasury SOL sent to the liquidity manager Ag3AkRaEbqu3yEVibhEQsgEAxoLrC2MyEcxSEXRxfCuu: 1% from 2026-09-09, 2% from 2026-09-11, 5% from 2026-09-15, 10% from 2026-09-26, 15% from 2026-10-03.',
    },
    HoldersRevenue: {
      [METRIC.TOKEN_BUY_BACK]: 'Treasury SOL not sent to the liquidity manager, swapped to ORE: 90% of the bought ORE is burned and 10% is distributed to ORE stakers.',
    },
  },
};

export default adapter;
