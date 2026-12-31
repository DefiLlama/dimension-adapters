import ADDRESSES from '../helpers/coreAssets.json'
// source: https://dune.com/queries/3819841/6424423
// https://dune.com/queries/4601837

import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { queryDuneSql } from "../helpers/dune";
import { METRIC } from '../helpers/metrics';
import { SOLANA_FLAT_TRANSFER_LAMPORTS } from '../helpers/solana';

const fetch: any = async (options: FetchOptions) => {
  // Determine which address/trader_id to use based on date 2024-11-16
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const cutoffTimestamp = 1731715200;
  const isNewAddress = options.startOfDay >= cutoffTimestamp;

  const address = isNewAddress ? '9RYJ3qr5eU5xAooqVcbmdeusjcViL5Nkiq7Gske3tiKq' : 'F4hJ3Ee3c5UuaorKAMfELBjYCjiiLH75haZTKqTywRP3';
  const traderId = isNewAddress ? '9RYJ3qr5eU5xAooqVcbmdeusjcViL5Nkiq7Gske3tiKq' : 'F4hJ3Ee3c5UuaorKAMfELBjYCjiiLH75haZTKqTywRP3';

  const query = `
    WITH
    all_fee_payments AS (
      SELECT
        tx_id,
        balance_change AS fee_token_amount
      FROM
        solana.account_activity
      WHERE
        TIME_RANGE
        AND address = '${address}'
        AND token_mint_address IS NULL
        AND balance_change > 0
        AND balance_change NOT IN (${SOLANA_FLAT_TRANSFER_LAMPORTS})
        AND tx_success
    ),
    validated_fee_payments AS (
      SELECT fee_token_amount
      FROM all_fee_payments fp
      WHERE EXISTS (
        SELECT 1
        FROM dex_solana.trades t
        WHERE t.tx_id = fp.tx_id
          AND TIME_RANGE
          AND trader_id != '${traderId}'
      )
    )
    SELECT
      COALESCE(SUM(fee_token_amount), 0) AS fee
    FROM
      validated_fee_payments
  `;

  const fees = await queryDuneSql(options, query);

  dailyFees.add(ADDRESSES.solana.SOL, fees[0].fee, METRIC.TRADING_FEES);
  dailyRevenue.add(ADDRESSES.solana.SOL, fees[0].fee, METRIC.TRADING_FEES);

  return {
    dailyFees,
    dailyRevenue,
  }
}

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.SOLANA],
  start: '2024-04-03',
  // BullX suspended trading in its app from 2026-06-01 (wallet functions only); its fee-sized receipts mostly end by 08:00 UTC that day.
  // The runner still runs the deadFrom day, so 2026-06-01 is the last day counted.
  deadFrom: '2026-06-01',
  dependencies: [Dependencies.DUNE],
  isExpensiveAdapter: true,
  methodology: {
    Fees: "All trading fees paid by users while using BullX bot.",
    Revenue: "Trading fees are collected by BullX protocol."
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.TRADING_FEES]: "SOL fees collected from user trades executed through the BullX trading bot on Solana DEXes.",
    },
    Revenue: {
      [METRIC.TRADING_FEES]: "SOL revenue retained by BullX protocol from user trading activity.",
    },
  }
};

export default adapter;
