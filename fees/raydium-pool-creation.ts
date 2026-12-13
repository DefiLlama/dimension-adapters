import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { queryDuneSql } from "../helpers/dune";
import ADDRESSES from '../helpers/coreAssets.json'

// pool creation fee receivers (wrapped SOL accounts of Raydium's multisig): https://docs.raydium.io/reference/program-addresses
const FEE_ACCOUNTS = [
  'DNXgeM9EiiaAbaWvwjHj9fQQLAX5ZsfHyvmYUNRAdNC8', // CPMM
  '7YttLkHDoNj9wyDur5pM1ejNaAvT9X4eqaYcHQqtj2G5', // AMM v4
];
// Dune records lamports sent into a wrapped SOL account under this native SOL mint
const NATIVE_SOL = 'So11111111111111111111111111111111111111111';

const EXCLUDED_OUTER_PROGRAMS = [
  'LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj', // LaunchLab migrations: Raydium's migration wallet pays the fee, e.g. tx Treetw5WJHCKuhFz9CDWb9Lu9TqQCAx4sqM3u7VKDvEYZ3s7V8gYa5HJSdYpwYZ5kfR7ejFffnYiQEY2EtBR2ym
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', // plain transfers
  '11111111111111111111111111111111', // plain transfers
];

const DUNE_INDEXING_DELAY = 10 * 60 * 60;

const list = (values: string[]) => values.map((i) => `'${i}'`).join(', ');

const fetch = async (options: FetchOptions) => {
  if (options.toTimestamp > Date.now() / 1e3 - DUNE_INDEXING_DELAY)
    throw new Error('raydium-pool-creation: day ended less than 10 hours ago, waiting for Dune Solana indexing');

  const rows: { amount: string | null }[] = await queryDuneSql(options, `
    SELECT CAST(SUM(amount) AS VARCHAR) AS amount
    FROM tokens_solana.transfers
    WHERE TIME_RANGE
      AND to_token_account IN (${list(FEE_ACCOUNTS)})
      AND token_mint_address IN (${list([NATIVE_SOL, ADDRESSES.solana.SOL])})
      AND outer_executing_account NOT IN (${list(EXCLUDED_OUTER_PROGRAMS)})
  `);

  const amount = rows?.[0]?.amount;
  if (!amount) throw new Error(`raydium-pool-creation: no pool creation fees on Dune for ${options.dateString}`);

  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  dailyFees.add(ADDRESSES.solana.SOL, amount, 'Pool Creation Fees');
  dailyRevenue.add(ADDRESSES.solana.SOL, amount, 'Pool Creation Fees To Treasury');

  return {
    dailyFees,
    dailyUserFees: dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailyHoldersRevenue: 0,
    dailySupplySideRevenue: 0,
  };
};

const methodology = {
  Fees: "Flat SOL fee paid by users to create a CPMM or AMM v4 pool on Raydium. CLMM pools have no creation fee, and the fee Raydium's own wallet pays when a LaunchLab token graduates is left out.",
  UserFees: "Flat SOL fee paid by users to create a CPMM or AMM v4 pool on Raydium.",
  Revenue: "All pool creation fees, received by Raydium's protocol multisig.",
  ProtocolRevenue: "All pool creation fees, received by Raydium's protocol multisig.",
  HoldersRevenue: "Pool creation fees are not used for RAY buybacks.",
  SupplySideRevenue: "Liquidity providers get no share of pool creation fees.",
};

const breakdownMethodology = {
  Fees: {
    'Pool Creation Fees': "Flat SOL fee paid by users to create a CPMM or AMM v4 pool on Raydium.",
  },
  UserFees: {
    'Pool Creation Fees': "Flat SOL fee paid by users to create a CPMM or AMM v4 pool on Raydium.",
  },
  Revenue: {
    'Pool Creation Fees To Treasury': "All pool creation fees, received by Raydium's protocol multisig.",
  },
  ProtocolRevenue: {
    'Pool Creation Fees To Treasury': "All pool creation fees, received by Raydium's protocol multisig.",
  },
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.SOLANA],
  start: '2024-01-01', // first payment into either account, 13:22 UTC
  dependencies: [Dependencies.DUNE],
  isExpensiveAdapter: true,
  methodology,
  breakdownMethodology,
};

export default adapter;
