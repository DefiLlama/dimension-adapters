import ADDRESSES from '../helpers/coreAssets.json'
// source: https://dune.com/adam_tehc/vectorfun
// https://dune.com/queries/4411229/7390130

import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { queryDuneSql } from "../helpers/dune";

const FEE_WALLETS = [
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
  '9umoGVjHCM5mm4UTyjq9QstAvg2DxdhgdECBuqkjji6x',
].map(wallet => `'${wallet}'`).join(', ')

const fetch: any = async (options: FetchOptions) => {
  const dailyFees = options.createBalances()

  const query = `
    SELECT COALESCE(SUM(balance_change), 0) AS fee
    FROM solana.account_activity
    WHERE TIME_RANGE
      AND address IN (${FEE_WALLETS})
      AND balance_change > 0
      AND tx_success
      AND tx_id IN (
        SELECT tx_id
        FROM dex_solana.trades
        WHERE TIME_RANGE
          AND trader_id NOT IN (${FEE_WALLETS})
      )
  `;

  const fees = await queryDuneSql(options, query);
  dailyFees.add(ADDRESSES.solana.SOL, fees[0].fee);

  return { dailyFees, dailyRevenue: dailyFees, dailyProtocolRevenue: dailyFees }
}

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.SOLANA],
  start: '2024-07-28',
  deadFrom: '2025-11-28', // Vector shut down after Coinbase's acquisition
  dependencies: [Dependencies.DUNE],
  isExpensiveAdapter: true,
  methodology: {
    Fees: "All trading and launching tokens fees paid by users.",
    Revenue: "All fees are collected by Vector.Fun protocol.",
    ProtocolRevenue: "Trading fees are collected by Vector.Fun protocol.",
  }
};

export default adapter;
