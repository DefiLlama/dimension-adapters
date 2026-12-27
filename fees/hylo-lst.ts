import { Dependencies, FetchOptions } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { getSqlFromFile, queryDuneSql } from "../helpers/dune";
import { assertDuneSolanaIndexed } from "../helpers/duneSolanaDex";
import { METRIC } from "../helpers/metrics";

const STAKING_REWARDS_TO_STAKERS = 'Staking Rewards To Stakers';

// Flash-loaned deposits and withdrawals of the 2026-12-11 Hylo exploit; Hylo set the fees they generated aside instead of keeping them
const EXPLOITS = [
  { date: "2026-12-11", signer: "7FLVBYpdyw8oXjzRSjAGKwfzumE5GjY6y9WM5xqMFoXE" },
];

const getExploitFees = async (options: FetchOptions, feeAccount: string, lstMint: string) => {
  const signers = EXPLOITS.filter((e) => e.date === options.dateString).map((e) => `'${e.signer}'`);
  if (!signers.length) return { inflows: 0, userFees: 0 };

  const rows = await queryDuneSql(options, `
    SELECT action, SUM(amount) / 1e9 AS amount
    FROM tokens_solana.transfers
    WHERE TIME_RANGE
      AND to_token_account = '${feeAccount}'
      AND token_mint_address = '${lstMint}'
      AND tx_signer IN (${signers.join(", ")})
    GROUP BY action
  `);
  const sum = (filtered: any[]) => filtered.reduce((total, row) => total + Number(row.amount), 0);
  return { inflows: sum(rows), userFees: sum(rows) };
};

const fetch = async (options: FetchOptions) => {
  assertDuneSolanaIndexed(options);

  const STAKE_POOL_RESERVE_ACCOUNT = "rz5G8P4tMbUS9NjwJbbbWMZqrCWEZGV3VmkNdNSn7s9";
  const STAKE_POOL_WITHDRAW_AUTHORITY = "2C9aTiNL6VyrPhFKspZC8BY9JeL3j4RtkPP2e4PrVAwP";
  const LST_FEE_TOKEN_ACCOUNT = "9mh4Y84YRaaT3EWdoEpkjZ2EVGycYmxvjuJ9krvGzAQx";
  const LST_MINT = 'hy1oXYgrBW6PVcJ4s6s2FKavRdwgWTXdfE69AxT7kPT';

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
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const addPool = (rows: any[], lstMint: string, exploitFees = { inflows: 0, userFees: 0 }) => {
    const amount = (metricType: string) =>
      Number(rows.find((row: any) => row.metric_type === metricType)?.amount) || 0;
    const stakingRewards = amount('dailyFees');
    // Jito MEV tips claimed by the pool's stake accounts; the minted epoch fee below is charged on them too
    const mevRewards = amount('dailyMevRewards');
    const feeAccountInflows = amount('dailyRevenue') - exploitFees.inflows;
    const userFees = amount('dailyUserFees') - exploitFees.userFees;

    const mintedFee = feeAccountInflows - userFees;

    dailyFees.addCGToken("solana", stakingRewards, METRIC.STAKING_REWARDS);
    dailyFees.addCGToken("solana", mevRewards, METRIC.MEV_REWARDS);
    dailyFees.add(lstMint, userFees * 1e9, METRIC.DEPOSIT_WITHDRAW_FEES);
    dailyRevenue.add(lstMint, feeAccountInflows * 1e9, METRIC.MANAGEMENT_FEES);
    dailySupplySideRevenue.addCGToken("solana", stakingRewards + mevRewards, STAKING_REWARDS_TO_STAKERS);
    dailySupplySideRevenue.add(lstMint, -mintedFee * 1e9, STAKING_REWARDS_TO_STAKERS);
  };

  addPool(results, LST_MINT, await getExploitFees(options, LST_FEE_TOKEN_ACCOUNT, LST_MINT));

  const STAKE_POOL_RESERVE_ACCOUNT_PLUS = "rp9wuHdLbzQzSDZmGXCwXbVNLWjuWBZCJZoXV6n6eJT";
  const STAKE_POOL_WITHDRAW_AUTHORITY_PLUS = "92rS1uTEmcATAjap6hW3M34jbNt67kK214PiSkbn25uK";
  const LST_FEE_TOKEN_ACCOUNT_PLUS = "GVraRwXx5UXJDHFUHyebBNySytkWdzUK7Z6QugbpZZEv";
  const LST_MINT_PLUS = 'hy1opf2bqRDwAxoktyWAj6f3UpeHcLydzEdKjMYGs2u';

  const query_plus = getSqlFromFile("helpers/queries/sol-lst.sql", {
    start: options.startTimestamp,
    end: options.endTimestamp,
    stake_pool_reserve_account: STAKE_POOL_RESERVE_ACCOUNT_PLUS,
    stake_pool_withdraw_authority: STAKE_POOL_WITHDRAW_AUTHORITY_PLUS,
    lst_fee_token_account: LST_FEE_TOKEN_ACCOUNT_PLUS,
    lst_mint: LST_MINT_PLUS,
    exclude_mints_filter: ""
  });

  const results_plus = await queryDuneSql(options, query_plus);

  addPool(results_plus, LST_MINT_PLUS);

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  };
};

const methodology = {
  Fees: 'Staking rewards (inflation and Jito MEV tips) from staked SOL on Hylo and Hylo+ staked solana, plus deposit/withdrawal fees paid by users',
  Revenue: 'Includes deposit and withdrawal fees and management fees collected by fee collector',
  ProtocolRevenue: 'Revenue going to treasury/team',
  SupplySideRevenue: 'Staking rewards distributed to LST stakers, net of the epoch fee',
}

const breakdownMethodology = {
  Fees: {
    [METRIC.STAKING_REWARDS]: 'Staking rewards earned on SOL staked through hyloSOL and hyloSOL+',
    [METRIC.MEV_REWARDS]: "Jito MEV tips claimed by the hyloSOL and hyloSOL+ stake accounts",
    [METRIC.DEPOSIT_WITHDRAW_FEES]: 'Deposit/withdrawal fees paid by users on their principal',
  },
  Revenue: {
    [METRIC.MANAGEMENT_FEES]: 'Deposit, withdrawal and management fees collected by the Hylo fee collector',
  },
  ProtocolRevenue: {
    [METRIC.MANAGEMENT_FEES]: 'Deposit, withdrawal and management fees going to the treasury/team',
  },
  SupplySideRevenue: {
    [STAKING_REWARDS_TO_STAKERS]: 'Staking rewards and MEV tips accruing to the LST stakers, less the epoch fee minted to the fee collector',
  },
}

export default {
  version: 1,
  fetch,
  chains: [CHAIN.SOLANA],
  start: "2025-07-25",
  dependencies: [Dependencies.DUNE],
  isExpensiveAdapter: true,
  methodology,
  breakdownMethodology,
  allowNegativeValue: true,
};
