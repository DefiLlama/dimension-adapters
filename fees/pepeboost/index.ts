import ADDRESSES from '../../helpers/coreAssets.json'
// source: https://dune.com/queries/4022970/6772481

import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { queryDuneResult, queryDuneSql } from "../../helpers/dune";
import { assertDuneSolanaIndexed } from "../../helpers/duneSolanaDex";
import { METRIC } from "../../helpers/metrics";

// G9PhF9C9 is labelled as "Pepe Boost Fees" on Solscan. Since 2026-03-04 bot trades also pay the fee to
// CeGo4wh5 (in SOL, or in USDC on USDC-quoted trades), whose first transaction (2026-03-03, 4yr5efxy...) was
// signed by the reward relayer below.
const FEE_WALLETS = ['G9PhF9C9H83mAjjkdJz4MDqkufiTPMJkx7TnKE1kFyCp', 'CeGo4wh5yi7BWcbLvV77esRkk1f9vdKbFEHycKFb78aE'];
const FEE_WALLET_LIST = FEE_WALLETS.map((w) => `'${w}'`).join(', ');
// Found via on-chain research; this is not an official team-provided address.
// Rewards are distributed daily at 00:00 UTC according to docs.
const REWARD_RELAYER = 'BXhkDUR2MCA6wPrnmUN1q2PHLqf973E5L3aqXzouojQE';

const fetch: any = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyUserFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const query = `
    WITH
    allFeePayments AS (
      SELECT
        tx_id,
        SUM(IF(address IN (${FEE_WALLET_LIST}), balance_change, 0)) AS fee_token_amount,
        SUM(IF(token_mint_address = '${ADDRESSES.solana.USDC}', token_balance_change, 0)) AS fee_usdc_amount
      FROM
        solana.account_activity
      WHERE
        TIME_RANGE
        AND tx_success
        AND (
          (address IN (${FEE_WALLET_LIST}) AND balance_change > 0)
          -- On USDC-quoted trades the fee is paid in USDC to the fee wallet's USDC token account.
          OR (token_balance_owner IN (${FEE_WALLET_LIST}) AND token_mint_address = '${ADDRESSES.solana.USDC}' AND token_balance_change > 0)
        )
      GROUP BY tx_id
    ),
    botTrades AS (
      SELECT
        trades.tx_id,
        MAX(fee_token_amount) AS fee,
        MAX(fee_usdc_amount) AS fee_usdc
      FROM
        dex_solana.trades AS trades
        JOIN allFeePayments AS feePayments ON trades.tx_id = feePayments.tx_id
      WHERE
        TIME_RANGE
        AND trades.trader_id NOT IN (${FEE_WALLET_LIST})
      GROUP BY trades.tx_id
    ),
    rewardPayouts AS (
      SELECT
        COALESCE(SUM(amount), 0) AS rewards
      FROM
        tokens_solana.transfers
      WHERE
        -- Rewards are distributed daily at 00:00 UTC; use a 15 minute buffer to count outbound SOL payouts from the relayer.
        block_time >= from_unixtime(${options.startOfDay - 15 * 60})
        AND block_time < from_unixtime(${options.startOfDay + 15 * 60})
        AND action = 'transfer'
        AND token_mint_address = 'So11111111111111111111111111111111111111111'
        AND from_owner = '${REWARD_RELAYER}'
        AND to_owner <> '${REWARD_RELAYER}'
        AND to_owner NOT IN (${FEE_WALLET_LIST})
    )
    SELECT
      (SELECT SUM(fee) FROM botTrades) AS fee,
      (SELECT SUM(fee_usdc) FROM botTrades) AS fee_usdc,
      (SELECT rewards FROM rewardPayouts) AS rewards
  `;

  let totalFees = 0;
  let usdcFees = 0;
  let rewards = 0;
  // The precomputed results read G9PhF9C9 only, so they serve only days before 2026-03-04, when CeGo4wh5
  // starts receiving fees. Days before 2026-03-04 are served from the precomputed per-day Dune results
  // (https://dune.com/queries/7788879); newer days run the live query built above.
  if (options.startOfDay < 1772582400) {
    const cached = await queryDuneResult(options, '7788879');
    const matched = cached.find(
      (r: any) => typeof r.day === 'string' && r.day.slice(0, 10) === options.dateString,
    );
    if (!matched) {
      throw new Error(`No cached pepeboost result for ${options.dateString}; re-run dune query 7788879`);
    }
    totalFees = Number(matched.fee_unfiltered_lamports ?? 0);
    rewards = Number(matched.rewards_lamports ?? 0);
  } else {
    assertDuneSolanaIndexed(options);
    const fees = await queryDuneSql(options, query);
    totalFees = Number(fees[0].fee);
    usdcFees = Number(fees[0].fee_usdc ?? 0);
    rewards = Number(fees[0].rewards);
  }
  dailyFees.add(ADDRESSES.solana.SOL, totalFees, METRIC.TRADING_FEES);
  dailyUserFees.add(ADDRESSES.solana.SOL, totalFees, METRIC.TRADING_FEES);
  dailyRevenue.add(ADDRESSES.solana.SOL, totalFees - rewards, 'Trading Fees To Protocol');
  dailyProtocolRevenue.add(ADDRESSES.solana.SOL, totalFees - rewards, 'Trading Fees To Protocol');
  // token_balance_change is in whole USDC
  dailyFees.add(ADDRESSES.solana.USDC, usdcFees * 1e6, METRIC.TRADING_FEES);
  dailyUserFees.add(ADDRESSES.solana.USDC, usdcFees * 1e6, METRIC.TRADING_FEES);
  dailyRevenue.add(ADDRESSES.solana.USDC, usdcFees * 1e6, 'Trading Fees To Protocol');
  dailyProtocolRevenue.add(ADDRESSES.solana.USDC, usdcFees * 1e6, 'Trading Fees To Protocol');
  dailySupplySideRevenue.add(ADDRESSES.solana.SOL, rewards, 'Referral/Cashback Payouts');

  return { dailyFees, dailyUserFees, dailyRevenue, dailyProtocolRevenue, dailySupplySideRevenue }
}

const methodology = {
  Fees: "Trading fees paid by users while using PepeBoost bot.",
  UserFees: "Trading fees paid by users while using PepeBoost bot.",
  Revenue: "Trading fees kept by PepeBoost protocol after referral/cashback payouts.",
  ProtocolRevenue: "Trading fees kept by the PepeBoost protocol after referral/cashback payouts; PepeBoost has no token, so all of it goes to the protocol.",
  SupplySideRevenue: "Referral/cashback payouts distributed from the PepeBoost reward relayer.",
}

const breakdownMethodology = {
  Fees: {
    [METRIC.TRADING_FEES]: "Trading fees paid by users while using PepeBoost bot.",
  },
  UserFees: {
    [METRIC.TRADING_FEES]: "Trading fees paid by users while using PepeBoost bot.",
  },
  Revenue: {
    'Trading Fees To Protocol': "Trading fees kept by PepeBoost protocol after referral/cashback payouts.",
  },
  ProtocolRevenue: {
    'Trading Fees To Protocol': "Trading fees kept by the PepeBoost protocol after referral/cashback payouts; PepeBoost has no token, so all of it goes to the protocol.",
  },
  SupplySideRevenue: {
    'Referral/Cashback Payouts': "Referral/cashback payouts distributed from the PepeBoost reward relayer.",
  },
}

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.SOLANA],
  dependencies: [Dependencies.DUNE],
  start: '2024-01-06',
  isExpensiveAdapter: true,
  allowNegativeValue: true, // Referral/cashback payouts can exceed same-day trading fees.
  methodology,
  breakdownMethodology,
};

export default adapter;
