import { ethers } from "ethers";
import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { addTokensReceived, getETHReceived, getSolanaReceived } from "../helpers/token";

// Solana fee wallet addresses
const solana_fee_wallet_addresses = [
  '25mYnjJ2MXHZH6NvTTdA63JvjgRVcuiaj6MRiEQNs1Dq',
  '9yj3zvLS3fDMqi1F8zhkaWfq8TZpZWHe6cz1Sgt7djXf',
  '8psNvWTrdNTiVRNzAgsou9kETXNJm2SXZyaKuJraVRtf',
  'CnmA6Zb8hLrG33AT4RTzKdGv1vKwRBKQQr8iNckvv8Yg',
  '2rQZb9xqQGwoCMDkpabbzDB9wyPTjSPj9WNhJodTaRHm',
  '9gnLg6NtVxaASvxtADLFKZ9s8yHft1jXb1Vu6gVKvh1J',
  'wtpXRqKLdGc7vpReogsRugv6EFCw4HBHcxm8pFcR84a',
  'D1NJy3Qq3RKBG29EDRj28ozbGwnhmM5yBUp8PonSYUnm',
];

const solana_blacklist_mints = [
  'DWxU1Ew5yjFebSui8xzRYPE3FwgGzp8F1iKcQFyUezJX',
  '2xaPstY4XqJ2gUA1mpph3XmvmPZGuTuJ658AeqX3gJ6F',
  'Dsx5h4jk8vyQjd8B9JF9cydNTz87KgPqUG2QCGH9PjCh',
];

// ETH fee wallet addresses
const eth_fee_wallet_addresses = [
  '0x1bcc58d165e5374d7b492b21c0a572fd61c0c2a0',
  '0x7afa9d836d2fccf172b66622625e56404e465dbd',
  '0x2cffed5d56eb6a17662756ca0fdf350e732c9818',
  // Took over from 0x2cffed5d on 2026-10-06. No transfer links the two wallets, the tie is behavioural: same 0.85% rate
  // (https://help.phantom.com/articles/5985106844435), switched in the same minutes on Ethereum and Base. On Ethereum:
  // last native to the old wallet in tx 0x34a80288481faea4d0edab6196a4648a8e654644ffc41a0f1d38c682b9300d7e (20:58:23 UTC),
  // first native to this one in tx 0x530f50835cb85b3c6a875fe618c203307953eeb8c4b34d93a1d2fb2fb5e08152 (20:57:59 UTC).
  '0x7d8eb200c45c273e3bef1bc55c09f76805158e96',
];

// Solana fetch function
const fetchSolana = async (options: FetchOptions) => {
  // throw new Error('Fix bug that inflates fees')
  const dailyFees = await getSolanaReceived({
    options,
    targets: solana_fee_wallet_addresses,
    blacklist_signers: solana_fee_wallet_addresses,
    blacklist_mints: solana_blacklist_mints,
  });
  return { dailyFees, dailyRevenue: dailyFees, dailyProtocolRevenue: dailyFees };
};

// Phantom sells its tokens for ETH through Matcha; those proceeds are not fees
const matcha_routers = [
  '0x8331f9ACcE69b02C281F40a00706f758665ccE77',
  '0x07d889ebae9E9203a0443EdBa3cB5ca499c4ceF1',
];
const token_excluded_senders = new Set([...eth_fee_wallet_addresses, ...matcha_routers].map(i => i.toLowerCase()));

const ENTRY_POINT_V07 = '0x0000000071727De22E5E9d8BAf0edAc6f37da032';
// Phantom's ERC-4337 paymaster: users' smart accounts repay the gas it sponsors to the fee wallets
const PHANTOM_PAYMASTER = '0x2cc0c7981d846b9f2a16276556f6e8cb52bfb633';
const USER_OPERATION_EVENT_TOPIC = '0x49628fd1471006c1482da88028e9ce4dbb080b815c9b0344d39e5a8e6ec1419f';

const getGasRepayments = async (options: FetchOptions) => {
  const sponsoredOps = await options.getLogs({
    target: ENTRY_POINT_V07,
    topics: [USER_OPERATION_EVENT_TOPIC, null, null, ethers.zeroPadValue(PHANTOM_PAYMASTER, 32)] as any,
    entireLog: true,
  });
  return new Set(sponsoredOps.map((log: any) => `${log.transactionHash}-0x${log.topics[2].slice(26)}`.toLowerCase()));
};

// ETH fetch function for each chain
const fetch = async (options: FetchOptions) => {
  // throw new Error('Fix bug that inflates fees')
  const dailyFees = await getETHReceived({
    options,
    targets: eth_fee_wallet_addresses,
    notFromSenders: matcha_routers,
  });
  const gasRepayments = await getGasRepayments(options);
  await addTokensReceived({
    options,
    targets: eth_fee_wallet_addresses,
    balances: dailyFees,
    logFilter: (log) => !token_excluded_senders.has(log.from) && !gasRepayments.has(`${log.transactionHash}-${log.from}`.toLowerCase()),
  });
  return { dailyFees, dailyRevenue: dailyFees, dailyProtocolRevenue: dailyFees };
};

const methodology = {
  Fees: 'Swap and bridge fees users pay Phantom (0.85% on most swaps), received by its fee wallets in the native coin or, on EVM chains, in the swapped token. Excludes the gas users repay to Phantom\'s ERC-4337 paymaster.',
  Revenue: 'Swap and bridge fees received by Phantom\'s fee wallets, all kept by Phantom.',
  ProtocolRevenue: 'Swap and bridge fees received by Phantom\'s fee wallets, all kept by Phantom.',
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  dependencies: [Dependencies.ALLIUM],
  methodology,
  adapter: {
    [CHAIN.SOLANA]: { fetch: fetchSolana },
    [CHAIN.ETHEREUM]: { fetch },
    [CHAIN.BASE]: { fetch },
    [CHAIN.POLYGON]: { fetch },
    [CHAIN.MONAD]: { fetch, start: '2025-11-24' },
  },
  isExpensiveAdapter: true
};

export default adapter;
