import ADDRESSES from "../helpers/coreAssets.json";
import { Dependencies, FetchOptions } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { getSqlFromFile, queryDuneSql } from "../helpers/dune";
import { METRIC } from "../helpers/metrics";

const STAKE_POOL_RESERVE_ACCOUNT = "8Yz53yBLY5M8riwQ2qmJR3cQxiTmBvT9n1GDUJJTJo9";
const STAKE_POOL_WITHDRAW_AUTHORITY = "GiqwVAud4dH939qajy4F33Cht84kzutxJnGHez4urXnJ";
const LST_FEE_TOKEN_ACCOUNT = "EJFWuuqatTzwmL4oh4XrwtFHL4twbnAqSfdQRzkLxArT";
const LST_MINT = 'CDCSoLckzozyktpAp9FWT3w92KFJVEUxAU7cNu2Jn3aX';

const CDCETH_FEE_RATE = 0.15; // ETH staking fee: https://help.crypto.com/en/articles/7886980-staking-crypto-on-crypto-com-app

const LABELS = {
  CRYPTO_COM: 'Staking Rewards To Crypto.com',
  STAKERS: 'Staking Rewards To Stakers',
};

const chainConfig = {
  [CHAIN.SOLANA]: { start: '2025-03-31' },
  [CHAIN.CRONOS]: { start: '2024-02-01' },
}

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();

  if (options.chain === CHAIN.SOLANA) {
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

    results.forEach((row: any) => {
      if (row.metric_type === 'dailyFees') {
        dailyFees.addCGToken("solana", row.amount || 0, METRIC.STAKING_REWARDS);
      } else if (row.metric_type === 'dailyMevRewards') {
        // Jito MEV tips claimed by the pool's stake accounts
        dailyFees.addCGToken("solana", row.amount || 0, METRIC.MEV_REWARDS);
      } else if (row.metric_type === 'dailyRevenue') {
        dailyRevenue.add(LST_MINT, Number(row.amount) * 1e9 || 0);
      } else if (row.metric_type === 'dailyUserFees') {
        dailyFees.add(LST_MINT, Number(row.amount) * 1e9 || 0);
      }
    });
  }
  else if (options.chain === CHAIN.CRONOS) {
    const token = '0x7a7c9db510aB29A2FC362a4c34260BEcB5cE3446'
    const totalSupply = await options.fromApi.call({ target: token, abi: "uint256:totalSupply" });
    const exchangeRateBefore = await options.fromApi.call({ target: token, abi: "uint256:exchangeRate" });
    const exchangeRateAfter = await options.toApi.call({ target: token, abi: "uint256:exchangeRate" });
    // exchangeRate is ETH per CDCETH and already net of the commission: https://crypto.com/document/cdceth_whitepaper
    const stakersRewards = (totalSupply * (exchangeRateAfter - exchangeRateBefore)) / 1e18
    const totalRewards = stakersRewards / (1 - CDCETH_FEE_RATE)
    const eth = `${CHAIN.ETHEREUM}:${ADDRESSES.null}`
    dailyFees.addTokenVannila(eth, totalRewards, METRIC.STAKING_REWARDS)
    dailyRevenue.addTokenVannila(eth, totalRewards * CDCETH_FEE_RATE, LABELS.CRYPTO_COM)
  } else {
    throw new Error(`Chain ${options.chain} not supported`);
  }

  const dailySupplySideRevenue = dailyFees.clone(1, LABELS.STAKERS);
  dailySupplySideRevenue.subtract(dailyRevenue, LABELS.STAKERS);

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  };
};

const methodology = {
  Fees: 'Staking rewards from staked ETH and SOL on Crypto.com EARN Product, including Jito MEV tips claimed by the SOL pool',
  Revenue: "15% commission on ETH staking rewards, plus the SOL pool's fee on staking rewards and its withdrawal fees",
  ProtocolRevenue: 'Revenue going to treasury/team',
  SupplySideRevenue: "Staking rewards left to CDCETH and CDCSOL holders after Crypto.com's fees",
}

const breakdownMethodology = {
  Fees: {
    [METRIC.STAKING_REWARDS]: 'Staking rewards from staked ETH and SOL on Crypto.com EARN Product',
    [METRIC.MEV_REWARDS]: "Jito MEV tips claimed by the SOL pool's stake accounts",
  },
  Revenue: {
    [LABELS.CRYPTO_COM]: '15% commission on ETH staking rewards.',
  },
  ProtocolRevenue: {
    [LABELS.CRYPTO_COM]: '15% commission on ETH staking rewards.',
  },
  SupplySideRevenue: {
    [LABELS.STAKERS]: "Staking rewards and Jito MEV tips left to CDCETH and CDCSOL holders after Crypto.com's fees.",
  },
}

export default {
  version: 1,
  fetch,
  adapter: chainConfig,
  isExpensiveAdapter: true,
  dependencies: [Dependencies.DUNE],
  methodology,
  breakdownMethodology,
  allowNegativeValue: true, // the SOL pool can collect fees on days without staking rewards, so supply side can be negative
};
