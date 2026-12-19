import { formatUnits, Interface } from 'ethers';
import { Dependencies, FetchOptions, SimpleAdapter } from '../../adapters/types';
import { getConfig } from '../../helpers/cache';
import { CHAIN } from '../../helpers/chains';
import ADDRESSES from '../../helpers/coreAssets.json';
import { getSqlFromFile, queryDuneSql } from '../../helpers/dune';
import { httpGet } from '../../utils/fetchURL';

const CCTP_FEES = 'CCTP Wrapper Fees';
const APP_FEES = 'NEAR Intents App Fees';
// StableFlow sets this recipient in its 1Click quotes: https://github.com/stableflow-ai/stableflow-app-frontend/blob/main/src/services/oneclick/index.ts
const APP_FEE_RECIPIENT = 'reffer.near';
const APP_FEE_REFERRAL = '1click-stableflow'; // The referral label recorded by the Intents contract.
const SOLANA_WRAPPER = '8whUZNSbjJXC2UDRpo3PXo5MHzhptwVTTwpSYuTgQJNY';
const DEPOSIT_EXECUTED = 'event DepositExecuted(address user, uint256 originalAmount, uint256 chargedAmount, uint256 fee, uint32 destinationDomain)';
const depositEvent = new Interface([DEPOSIT_EXECUTED]);
const indexedDepositEvent = new Interface([DEPOSIT_EXECUTED.replace('address user', 'address indexed user')]);
const INTENTS_TOKENS = 'https://1click.chaindefuser.com/v0/tokens';
const START = '2025-10-10'; // Start of the existing StableFlow bridge-volume adapter.

// StableFlow's CCTP wrappers: https://github.com/stableflow-ai/stableflow-app-frontend/blob/main/src/services/cctp/contract.ts
// CCTP uses native USDC, including on chains where coreAssets.USDC is the older bridged token.
const sharedWrapper = '0x54Cf68aB8f68813F2a2dF20Af72D19c44485a0b2';
const cctp: Record<string, { wrapper: string; usdc: string; start?: string; maxBlockRange?: number }> = {
  [CHAIN.ETHEREUM]: { wrapper: sharedWrapper, usdc: ADDRESSES.ethereum.USDC },
  [CHAIN.ARBITRUM]: { wrapper: sharedWrapper, usdc: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831' },
  [CHAIN.OPTIMISM]: { wrapper: sharedWrapper, usdc: '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85' },
  [CHAIN.POLYGON]: { wrapper: '0x7A18854b695BA7efB7229c17D0E1Cd2679481D28', usdc: '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359' },
  [CHAIN.AVAX]: { wrapper: '0xB6E3a1165aC3E0c370e316C27E959482460dBeDD', usdc: ADDRESSES.avax.USDC },
  [CHAIN.BASE]: { wrapper: '0x7092B8E5445Fca836B0f9780c77C38C7cbb9A43D', usdc: ADDRESSES.base.USDC },
  // First days with activity on these chains in StableFlow's bridge-volume API.
  [CHAIN.PHAROS]: {
    wrapper: '0x53812feae0fd2c43f8e6d8847a7f5d035f1d1f8f',
    usdc: ADDRESSES.pharos.USDC,
    start: '2026-07-22',
    maxBlockRange: 5_000, // Keep log queries within the public RPC's accepted range.
  },
  [CHAIN.ARC]: {
    wrapper: '0xa9d6546533Ad7929C7aF1B924a63cBe807a10809',
    usdc: ADDRESSES.arc.USDC,
    start: '2026-09-21',
    maxBlockRange: 5_000,
  },
};

interface IntentsToken {
  assetId: string;
  decimals: number;
  coingeckoId?: string;
}

async function addAppFees(options: FetchOptions, dailyFees: ReturnType<FetchOptions['createBalances']>) {
  const sql = getSqlFromFile('fees/stableflow/near.sql', {
    day: options.dateString,
    recipient: APP_FEE_RECIPIENT,
    referral: APP_FEE_REFERRAL,
  });
  const rows: { token: string; amount: string }[] = await queryDuneSql(options, sql);
  if (!rows.length) return;

  // Use the registry to identify the underlying asset and its decimals, then price it at the fetch window.
  const assets: IntentsToken[] = await getConfig('stableflow-intents-tokens', undefined, {
    fetcher: async () => {
      const tokens = await httpGet(INTENTS_TOKENS, { timeout: 10_000 });
      if (!Array.isArray(tokens) || !tokens.length) throw new Error('StableFlow: missing 1Click token metadata');
      return tokens;
    },
  });
  if (!Array.isArray(assets) || !assets.length) throw new Error('StableFlow: missing 1Click token metadata');
  const byId = new Map(assets.map(token => [token.assetId, token]));
  for (const { token, amount } of rows) {
    const asset = byId.get(token);
    if (!asset?.coingeckoId || !Number.isSafeInteger(asset.decimals) || asset.decimals < 0) {
      throw new Error(`StableFlow: missing price metadata for ${token}`);
    }
    dailyFees.addCGToken(asset.coingeckoId, formatUnits(amount, asset.decimals), APP_FEES);
  }
}

async function fetch(options: FetchOptions) {
  const dailyFees = options.createBalances();

  if (options.chain === CHAIN.NEAR) {
    await addAppFees(options, dailyFees);
  } else if (options.chain === CHAIN.SOLANA) {
    const sql = getSqlFromFile('fees/stableflow/solana.sql', { wrapper: SOLANA_WRAPPER });
    const rows: { mint: string; amount: string; invalid_deposits: number }[] = await queryDuneSql(options, sql);
    for (const { mint, amount, invalid_deposits } of rows) {
      if (!mint || Number(invalid_deposits) !== 0 || amount == null) throw new Error('StableFlow: invalid Solana wrapper deposit');
      dailyFees.add(mint, amount, CCTP_FEES);
    }
  } else {
    const { wrapper, usdc, maxBlockRange } = cctp[options.chain];
    const deposits = await options.getLogs({ target: wrapper, eventAbi: DEPOSIT_EXECUTED, maxBlockRange, entireLog: true, parseLog: false });
    let total = 0n;
    for (const log of deposits) {
      // Some wrappers index the sender. The event signature and the fee fields are the same.
      const decoder = log.topics.length === 2 ? indexedDepositEvent : depositEvent;
      const deposit = decoder.parseLog(log);
      if (!deposit) throw new Error(`StableFlow: invalid CCTP deposit event on ${options.chain}`);
      const { originalAmount, chargedAmount, fee } = deposit.args;
      const retained = BigInt(fee);
      if (retained < 0n || BigInt(originalAmount) - BigInt(chargedAmount) !== retained) {
        throw new Error(`StableFlow: inconsistent CCTP deposit on ${options.chain}`);
      }
      total += retained;
    }
    if (total > 0n) dailyFees.add(usdc, total, CCTP_FEES);
  }

  return { dailyFees, dailyRevenue: dailyFees, dailyProtocolRevenue: dailyFees };
}

const retainedFees = 'Fees StableFlow keeps from its CCTP bridge wrappers and NEAR Intents app fees.';
const breakdown = {
  [CCTP_FEES]: "USDC retained by StableFlow when a CCTP deposit is made. Excludes Circle's transfer fee and network gas.",
  [APP_FEES]: "Fees credited to StableFlow's 1Click affiliate account when a NEAR intent executes.",
};

const adapter: SimpleAdapter = {
  version: 1, // Dune runs once a day for Solana and NEAR.
  fetch,
  adapter: {
    [CHAIN.NEAR]: { start: START },
    [CHAIN.SOLANA]: { start: START },
    ...Object.fromEntries(Object.entries(cctp).map(([chain, config]) => [chain, { start: config.start ?? START }])),
  },
  dependencies: [Dependencies.DUNE],
  doublecounted: true, // NEAR Intents already includes affiliate fees in its gross fees.
  methodology: { Fees: retainedFees, Revenue: retainedFees, ProtocolRevenue: retainedFees },
  breakdownMethodology: { Fees: breakdown, Revenue: breakdown, ProtocolRevenue: breakdown },
};

export default adapter;
