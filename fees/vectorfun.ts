import ADDRESSES from '../helpers/coreAssets.json'
// source: https://dune.com/adam_tehc/vectorfun
// https://dune.com/queries/4411229/7390130

import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { queryDuneSql } from "../helpers/dune";
import { assertDuneSolanaIndexed } from "../helpers/duneSolanaDex";

const fetch: any = async (options: FetchOptions) => {
  assertDuneSolanaIndexed(options)
  const dailyFees = options.createBalances()

  // each fee payment counts once: a multi-hop swap has one dex_solana.trades row per hop, all with the same tx_id
  const query = `
        WITH
        allFeePayments AS (
            SELECT
              tx_id,
              balance_change AS fee_token_amount
            FROM
              solana.account_activity
            WHERE
              block_time >= TIMESTAMP '2024-07-28'
              AND TIME_RANGE
              AND address IN (
                'EvMii962PiDkygT6qHWVTDamadqhDyHu4Mco7aNfRsp8',
                '5Arp4KGGXdobT8LxSBLRLUDYEa3rh77frgEYsvTHTYka',
                '5W3rMZSgus2mQVb2dYA9qR8Z1YLzcu5fjBNm8P3wmoEw',
                'GdZJRqonwzeWRneFVrniwU5PeQqJa7bB8G12qdQqhU1H',
                '7etTJL5WnHidy4AD1JbwBo76BtPtnxAmRRbG7un6QjYX',
                '66eUcZJT8BNQZoGiLGfv9yBts2uxWQxCy3UuBnDT5rG1',
                'BtqgEzQDCH3JFjJ6hFRsQB7Aacg9zmV6yDR96vH5vyC5',
                's1gnrNn3b3zs1MCAGYzXsBn13v41HP9nq4JZZGpLESL',
                '9ZeKZdYzVii2a22ajnXSkVrqkwkkyjWpkjT3oVyEqw46',
                '8YihpEuQnMoRYgRPdWSPbVLXmP8Fwzzbr8YZCYY6Fmf1',
                '9umoGVjHCM5mm4UTyjq9QstAvg2DxdhgdECBuqkjji6x'
              )
              AND balance_change > 0
              AND tx_success
        )
        SELECT
          SUM(fee_token_amount) AS fee
        FROM
          allFeePayments
        WHERE
          tx_id IN (
            SELECT tx_id
            FROM dex_solana.trades AS trades
            WHERE
              TIME_RANGE
              AND trades.trader_id NOT IN (
            'EvMii962PiDkygT6qHWVTDamadqhDyHu4Mco7aNfRsp8',
            '5Arp4KGGXdobT8LxSBLRLUDYEa3rh77frgEYsvTHTYka',
            '5W3rMZSgus2mQVb2dYA9qR8Z1YLzcu5fjBNm8P3wmoEw',
            'GdZJRqonwzeWRneFVrniwU5PeQqJa7bB8G12qdQqhU1H',
            '7etTJL5WnHidy4AD1JbwBo76BtPtnxAmRRbG7un6QjYX',
            '66eUcZJT8BNQZoGiLGfv9yBts2uxWQxCy3UuBnDT5rG1',
            'BtqgEzQDCH3JFjJ6hFRsQB7Aacg9zmV6yDR96vH5vyC5',
            '9ZeKZdYzVii2a22ajnXSkVrqkwkkyjWpkjT3oVyEqw46',
            's1gnrNn3b3zs1MCAGYzXsBn13v41HP9nq4JZZGpLESL',
            '8YihpEuQnMoRYgRPdWSPbVLXmP8Fwzzbr8YZCYY6Fmf1',
            '9umoGVjHCM5mm4UTyjq9QstAvg2DxdhgdECBuqkjji6x'
              )
          )
    `;

  const fees = await queryDuneSql(options, query);
  if (!fees.length) throw new Error('vectorfun: Dune returned no rows')
  // SUM over no rows is null: add nothing rather than a null amount
  if (fees[0].fee !== null) dailyFees.add(ADDRESSES.solana.SOL, fees[0].fee);

  return { dailyFees, dailyRevenue: dailyFees, dailyProtocolRevenue: dailyFees }
}

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.SOLANA],
  start: '2024-07-28',
  deadFrom: '2025-11-28', // Vector app wound down after Coinbase's acquisition; last fee receipts on 2025-11-27
  dependencies: [Dependencies.DUNE],
  isExpensiveAdapter: true,
  methodology: {
    Fees: "All trading and launching tokens fees paid by users.",
    Revenue: "All fees are collected by Vector.Fun protocol.",
    ProtocolRevenue: "Trading fees are collected by Vector.Fun protocol.",
  }
};

export default adapter;