// Jito staked SOL revenue is already included in the jito-dao adapter

import { Dependencies, FetchOptions } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { getSqlFromFile, queryDuneSql } from "../../helpers/dune";
import { assertDuneSolanaIndexed } from "../../helpers/duneSolanaDex";
import ADDRESSES from "../../helpers/coreAssets.json";
import { METRIC } from "../../helpers/metrics";

const STAKE_POOL_RESERVE_ACCOUNT = "BgKUXdS29YcHCFrPm5M8oLHiTzZaMDjsebggjoaQ6KFL";
const STAKE_POOL_WITHDRAW_AUTHORITY = "6iQKfEyhr3bZMotVkW6beNZz5CPAkiwvgV2CTje9pVSS";
const LST_FEE_TOKEN_ACCOUNT = "feeeFLLsam6xZJFc6UQFrHqkvVt4jfmVvi2BRLkUZ4i";
const LST_MINT = ADDRESSES.solana.JitoSOL;

const fetch = async (options: FetchOptions) => {
  assertDuneSolanaIndexed(options);

  const query = getSqlFromFile("helpers/queries/sol-lst.sql", {
    start: options.startTimestamp,
    end: options.endTimestamp,
    stake_pool_reserve_account: STAKE_POOL_RESERVE_ACCOUNT,
    stake_pool_withdraw_authority: STAKE_POOL_WITHDRAW_AUTHORITY,
    lst_fee_token_account: LST_FEE_TOKEN_ACCOUNT,
    lst_mint: LST_MINT,
    exclude_mints_filter: ""
  });

  const results = await queryDuneSql(options, query);

  const dailyFees = options.createBalances();
  // const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances()

  results.forEach((row: any) => {
    // The dailyMevRewards row is left out on purpose: this listing and Jito MEV Tips (fees/jito-mev-tips) share the Jito
    // parent, and that listing already counts the tips, so adding them here would count them twice on the parent.
    // The pool's 4% epoch fee on these rewards is minted as JitoSOL to the manager fee account and counted in Jito DAO's
    // Fees (fees/jito, JITOSOL_FEES), so this listing's Fees are the stakers' 96% only, or the parent counts the 4% twice.
    if (row.metric_type === 'dailyFees') {
      dailyFees.addCGToken("solana", Number(row.amount) * 0.96 || 0, METRIC.STAKING_REWARDS);
      dailySupplySideRevenue.addCGToken("solana", Number(row.amount) * 0.96 || 0, METRIC.STAKING_REWARDS);
    // } else if (row.metric_type === 'dailyRevenue') {
    //   dailyRevenue.addCGToken("jito-staked-sol", row.amount || 0);
    }
  });

  return {
    dailyFees,
    dailySupplySideRevenue,
    dailyRevenue: 0,
    dailyProtocolRevenue: 0,
    // dailyHoldersRevenue: 0,
  };
};

const methodology = {
  Fees: "The stakers' 96% of the staking rewards from staked SOL on jito staked solana. The pool's 4% fee on them is counted in Jito DAO, and Jito MEV tips claimed by the pool are counted in Jito MEV Tips, both under the same parent.",
  Revenue: 'The protocol takes 4% of the staking rewards as revenue, but we count them in the Jito DAO adapter to avoid double counting on the parent protocol.',
  ProtocolRevenue: 'The protocol takes 4% of the staking rewards as revenue, but we count them in the Jito DAO adapter to avoid double counting on the parent protocol.',
  HoldersRevenue: 'No revenue share to JTO token holders.',
  SupplySideRevenue: '96% of the staking rewards go to stakers'

}

export default {
  version: 1,
  methodology,
  fetch,
  chains: [CHAIN.SOLANA],
  start: "2022-11-21",
  dependencies: [Dependencies.DUNE],
  isExpensiveAdapter: true,
  breakdownMethodology: {
    Fees: {
      [METRIC.STAKING_REWARDS]: "Staking rewards from staked SOL on Jito, less the pool's 4% fee, which is counted in Jito DAO",
    },
    SupplySideRevenue: {
      [METRIC.STAKING_REWARDS]: '96% of the staking rewards are distributed to jitoSOL'
    }
  } ,
};
