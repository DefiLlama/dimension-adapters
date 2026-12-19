import { Dependencies, FetchOptions, SimpleAdapter } from '../../adapters/types';
import { CHAIN } from '../../helpers/chains';
import { queryDuneSql } from '../../helpers/dune';
import { assertDuneSolanaIndexed } from '../../helpers/duneSolanaDex';
import { METRIC } from '../../helpers/metrics';
import { addOneToken, isCoreAsset } from '../../helpers/prices';

// Meteora DLMM Pro volume and fees from the decoded EvtSwap event.
// Amounts are pool-side and gross of trading fees. amount_in minus the Token-2022 input transfer fee; any input-side
// trading fee is already included. amount_out plus the output transfer fee, plus the five trading fees when they are
// charged on the output (fees_on_input false).
// Fees: mm_fee goes to LPs, limit_order_fee to limit-order makers, host_fee to the swap's referral account,
// partner_fee to the pool's partner, protocol_fee to Meteora. All five are in the token fees_on_token_x names.
// Each pool's mints come from its EvtInitializePool event, or from the decoded swap instruction of the same window.

// program id from the official IDL: https://github.com/MeteoraAg/dlmm-pro-sdk/blob/main/src/idl/dlmm-pro/dlmm_pro.json
const DLMM_PRO_PROGRAM = 'dPro1D5wiqnGMH8vMDG23jh35btTHoWdyqXjqkqxe8n';
// share of the day's swaps allowed to have no pool mints (they cannot be valued)
const MAX_SHARE_UNMAPPED = 0.001;

const LIMIT_ORDER_FEES = 'Limit Order Fees';
const REFERRAL_FEES = 'Referral Fees';
const PARTNER_FEES = 'Partner Fees';

// fee columns in the query result, with the supply-side label each one is reported under
const SUPPLY_SIDE_FEES: [string, string][] = [
  ['mm_fee', METRIC.LP_FEES],
  ['limit_order_fee', LIMIT_ORDER_FEES],
  ['host_fee', REFERRAL_FEES],
  ['partner_fee', PARTNER_FEES],
];

const fetch = async (options: FetchOptions) => {
  assertDuneSolanaIndexed(options);

  const dateRange = (prefix: string) => `
    ${prefix}_block_date >= CAST(from_unixtime(${options.startTimestamp}) AS DATE)
    AND ${prefix}_block_date <= CAST(from_unixtime(${options.endTimestamp} - 1) AS DATE)
    AND ${prefix}_block_time >= from_unixtime(${options.startTimestamp})
    AND ${prefix}_block_time < from_unixtime(${options.endTimestamp})`;
  const u64 = (column: string) => `CAST(${column} AS DECIMAL(38, 0))`;

  const rows: any[] = await queryDuneSql(options, `
    WITH swaps AS (
      SELECT
        pool,
        swap_for_y,
        fees_on_token_x,
        ${u64('amount_in')} - ${u64('transfer_fee_in')} AS pool_in,
        ${u64('amount_out')} + ${u64('transfer_fee_out')}
          + IF(fees_on_input, 0, ${['mm_fee', 'limit_order_fee', 'host_fee', 'partner_fee', 'protocol_fee'].map(u64).join(' + ')}) AS pool_out,
        ${u64('mm_fee')} AS mm_fee,
        ${u64('limit_order_fee')} AS limit_order_fee,
        ${u64('host_fee')} AS host_fee,
        ${u64('partner_fee')} AS partner_fee,
        ${u64('protocol_fee')} AS protocol_fee
      FROM meteora_solana.dlmm_pro_evt_evtswap
      WHERE ${dateRange('evt')}
        AND evt_executing_account = '${DLMM_PRO_PROGRAM}'
    ),
    pools AS (
      SELECT pool, max(token_x) AS token_x, max(token_y) AS token_y
      FROM (
        SELECT pool, token_x_mint AS token_x, token_y_mint AS token_y
        FROM meteora_solana.dlmm_pro_evt_evtinitializepool
        WHERE evt_executing_account = '${DLMM_PRO_PROGRAM}'
        UNION ALL
        SELECT account_pool, account_token_x_mint, account_token_y_mint
        FROM meteora_solana.dlmm_pro_call_swap
        WHERE ${dateRange('call')}
      )
      GROUP BY pool
    )
    SELECT
      p.token_x,
      p.token_y,
      s.fees_on_token_x,
      sum(IF(s.swap_for_y, s.pool_in, s.pool_out)) AS x_amount,
      sum(IF(s.swap_for_y, s.pool_out, s.pool_in)) AS y_amount,
      sum(s.mm_fee) AS mm_fee,
      sum(s.limit_order_fee) AS limit_order_fee,
      sum(s.host_fee) AS host_fee,
      sum(s.partner_fee) AS partner_fee,
      sum(s.protocol_fee) AS protocol_fee,
      count(*) AS swaps
    FROM swaps s
    LEFT JOIN pools p ON p.pool = s.pool
    GROUP BY 1, 2, 3
  `);

  // no swaps at all until 2026-11-08; from 2026-11-09 the program trades every day, so an empty result means Dune has not decoded the window
  if (!rows.length && options.dateString >= '2026-11-09') throw new Error('meteora-dlmm-pro: no swap events on Dune for this window');

  const totalSwaps = rows.reduce((sum, row) => sum + Number(row.swaps), 0);
  const unmappedSwaps = rows.filter((row) => !row.token_x || !row.token_y).reduce((sum, row) => sum + Number(row.swaps), 0);
  if (unmappedSwaps > totalSwaps * MAX_SHARE_UNMAPPED)
    throw new Error(`meteora-dlmm-pro: ${unmappedSwaps} of ${totalSwaps} swaps have no pool mints`);
  if (unmappedSwaps) console.log(`meteora-dlmm-pro: skipped ${unmappedSwaps} of ${totalSwaps} swaps with no pool mints`);

  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  for (const row of rows) {
    if (!row.token_x || !row.token_y) continue;
    const x = { token: row.token_x, amount: Number(row.x_amount) };
    const y = { token: row.token_y, amount: Number(row.y_amount) };
    addOneToken({ chain: options.chain, balances: dailyVolume, token0: x.token, amount0: x.amount, token1: y.token, amount1: y.amount });

    // value fees in the pair's core asset when the fee token is not one, at the pair's average rate of the day
    const [feeSide, otherSide] = row.fees_on_token_x ? [x, y] : [y, x];
    const toFeeValue = (amount: number): [string, number] =>
      isCoreAsset(options.chain, feeSide.token) || !isCoreAsset(options.chain, otherSide.token) || !feeSide.amount
        ? [feeSide.token, amount]
        : [otherSide.token, amount * otherSide.amount / feeSide.amount];

    const [protocolToken, protocolFee] = toFeeValue(Number(row.protocol_fee));
    dailyFees.add(protocolToken, protocolFee, METRIC.SWAP_FEES);
    dailyRevenue.add(protocolToken, protocolFee, METRIC.PROTOCOL_FEES);
    for (const [column, label] of SUPPLY_SIDE_FEES) {
      const [token, amount] = toFeeValue(Number(row[column]));
      dailyFees.add(token, amount, METRIC.SWAP_FEES);
      dailySupplySideRevenue.add(token, amount, label);
    }
  }

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  };
};

const FEES = 'Swap fees paid by traders: LP, limit-order, referral, partner and protocol fees. Fees in a token without a reliable price are valued through the other token of the pair at its average rate that day.';

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.SOLANA],
  start: '2026-11-06',
  dependencies: [Dependencies.DUNE],
  isExpensiveAdapter: true,
  methodology: {
    Volume: 'Swap volume across all Meteora DLMM Pro pools, from the decoded swap events.',
    Fees: FEES,
    UserFees: FEES,
    Revenue: 'Protocol share of swap fees.',
    ProtocolRevenue: 'Protocol share of swap fees.',
    SupplySideRevenue: 'Swap fees paid to liquidity providers, limit-order makers, swap referrers and pool partners.',
  },
  breakdownMethodology: {
    Fees: { [METRIC.SWAP_FEES]: 'Swap fees paid by traders.' },
    UserFees: { [METRIC.SWAP_FEES]: 'Swap fees paid by traders.' },
    Revenue: { [METRIC.PROTOCOL_FEES]: 'Protocol share of swap fees.' },
    ProtocolRevenue: { [METRIC.PROTOCOL_FEES]: 'Protocol share of swap fees.' },
    SupplySideRevenue: {
      [METRIC.LP_FEES]: 'Swap fees paid to liquidity providers.',
      [LIMIT_ORDER_FEES]: 'Swap fees paid to limit-order makers whose orders were filled.',
      [REFERRAL_FEES]: 'Swap fees paid to the referral account of the swap.',
      [PARTNER_FEES]: 'Swap fees paid to the pool partner.',
    },
  },
};

export default adapter;
