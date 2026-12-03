import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { queryDuneSql } from "../helpers/dune";

// Creating a pool on Raydium costs a flat amount of SOL, paid to one wrapped SOL account per program. Both accounts are
// owned by Raydium's protocol multisig GThUX1Atko4tqhN2NaiTazWSeFWMuiUvfFnyJyUghFMJ and are listed as the pool creation
// fee receivers on https://docs.raydium.io/reference/program-addresses. CLMM pools have no creation fee.
const FEE_ACCOUNTS = [
  'DNXgeM9EiiaAbaWvwjHj9fQQLAX5ZsfHyvmYUNRAdNC8', // CPMM
  '7YttLkHDoNj9wyDur5pM1ejNaAvT9X4eqaYcHQqtj2G5', // AMM v4
];
const WSOL = 'So11111111111111111111111111111111111111112';
// Dune's mint for native SOL, which is how it records lamports sent into a wrapped SOL account
const NATIVE_SOL = 'So11111111111111111111111111111111111111111';

// Instructions whose outermost program is one of these are not users creating a pool:
const EXCLUDED_OUTER_PROGRAMS = [
  // LaunchLab migrations: Raydium's own migration wallet RAYpQbFNq9i3mu6cKpTKKRwwHFDeK5AuZz8xvxUrCgw pays the fee, so
  // it is Raydium paying itself, e.g. tx Treetw5WJHCKuhFz9CDWb9Lu9TqQCAx4sqM3u7VKDvEYZ3s7V8gYa5HJSdYpwYZ5kfR7ejFffnYiQEY2EtBR2ym
  'LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj',
  // plain transfers into the fee accounts
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  '11111111111111111111111111111111',
];

const list = (values: string[]) => values.map((i) => `'${i}'`).join(', ');

const fetch = async (options: FetchOptions) => {
  const rows: { amount: string | null }[] = await queryDuneSql(options, `
    SELECT CAST(SUM(amount) AS VARCHAR) AS amount
    FROM tokens_solana.transfers
    WHERE block_date = DATE '${options.dateString}'
      AND TIME_RANGE
      AND to_token_account IN (${list(FEE_ACCOUNTS)})
      AND token_mint_address IN (${list([NATIVE_SOL, WSOL])})
      AND outer_executing_account NOT IN (${list(EXCLUDED_OUTER_PROGRAMS)})
  `);

  const amount = rows?.[0]?.amount;
  // pools are created every day, so an empty day means the Dune table is behind
  if (!amount) throw new Error(`raydium-pool-creation: no pool creation fees on Dune for ${options.dateString}`);

  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  dailyFees.add(WSOL, amount, 'Pool Creation Fees');
  dailyRevenue.add(WSOL, amount, 'Pool Creation Fees To Treasury');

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
