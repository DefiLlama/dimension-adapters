import { formatUnits, Interface } from 'ethers';
import { Dependencies, FetchOptions, SimpleAdapter } from '../../adapters/types';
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
const TOKEN_CACHE_MS = 60 * 60 * 1000;
const START = '2025-10-10'; // Start of the existing StableFlow bridge-volume adapter.

// StableFlow's CCTP wrappers: https://github.com/stableflow-ai/stableflow-app-frontend/blob/main/src/services/cctp/contract.ts
// CCTP uses native USDC, including on chains where coreAssets.USDC is the older bridged token.
const sharedWrapper = '0x54Cf68aB8f68813F2a2dF20Af72D19c44485a0b2';
type CctpConfig = { start: string; wrapper: string; usdc: string; maxBlockRange?: number };
const chainConfig: Record<string, { start: string } | CctpConfig> = {
  [CHAIN.NEAR]: { start: START },
  [CHAIN.SOLANA]: { start: '2025-11-13' }, // The wrapper was deployed on this UTC day.
  [CHAIN.ETHEREUM]: {
    wrapper: sharedWrapper,
    usdc: ADDRESSES.ethereum.USDC,
    start: '2025-11-07', // Deployed at block 23744912.
  },
  [CHAIN.ARBITRUM]: { start: START, wrapper: sharedWrapper, usdc: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831' },
  [CHAIN.OPTIMISM]: {
    wrapper: sharedWrapper,
    usdc: '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85',
    start: '2025-11-04', // Deployed at block 143328036.
  },
  [CHAIN.POLYGON]: { start: START, wrapper: '0x7A18854b695BA7efB7229c17D0E1Cd2679481D28', usdc: '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359' },
  [CHAIN.AVAX]: {
    wrapper: '0xB6E3a1165aC3E0c370e316C27E959482460dBeDD',
    usdc: ADDRESSES.avax.USDC,
    start: '2025-11-04', // Deployed at block 71400931.
    maxBlockRange: 10_000, // Supported by the PublicNode archive RPC.
  },
  [CHAIN.BASE]: { start: START, wrapper: '0x7092B8E5445Fca836B0f9780c77C38C7cbb9A43D', usdc: ADDRESSES.base.USDC },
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

let tokenCache: { expiresAt: number; tokens: Promise<Map<string, IntentsToken>> } | undefined;

function getTokenRegistry() {
  if (tokenCache && tokenCache.expiresAt > Date.now()) return tokenCache;

  const tokens = httpGet(INTENTS_TOKENS, { timeout: 10_000 }).then((assets: IntentsToken[]) => {
    if (!Array.isArray(assets) || !assets.length) throw new Error('StableFlow: missing 1Click token metadata');
    return new Map(assets.map(token => [token.assetId, token]));
  });
  const registry = { expiresAt: Date.now() + TOKEN_CACHE_MS, tokens };
  tokenCache = registry;
  // A retry should fetch fresh metadata after a failed request, even in the same worker.
  tokens.catch(() => {
    if (tokenCache === registry) tokenCache = undefined;
  });
  return registry;
}

function assertDuneIndexed(options: FetchOptions, rows: { indexed: boolean }[]) {
  if (rows[0]?.indexed !== true) {
    throw new Error(`StableFlow: Dune has not indexed ${options.chain} past ${options.dateString} yet`);
  }
}

async function addAppFees(options: FetchOptions, dailyFees: ReturnType<FetchOptions['createBalances']>) {
  const sql = getSqlFromFile('fees/stableflow/near.sql', {
    day: options.dateString,
    recipient: APP_FEE_RECIPIENT,
    referral: APP_FEE_REFERRAL,
  });
  const rows: { indexed: boolean; token: string | null; amount: string | null }[] = await queryDuneSql(options, sql);
  assertDuneIndexed(options, rows);
  if (rows[0].token === null) return;

  // Use the registry to identify the underlying asset and its decimals, then price it at the fetch window.
  const registry = getTokenRegistry();
  const byId = await registry.tokens;
  for (const { token, amount } of rows) {
    if (!token || amount == null) throw new Error('StableFlow: invalid NEAR Intents fee');
    const asset = byId.get(token);
    if (!asset?.coingeckoId || !Number.isSafeInteger(asset.decimals) || asset.decimals < 0) {
      if (tokenCache === registry) tokenCache = undefined;
      throw new Error(`StableFlow: missing price metadata for ${token}`);
    }
    // The SDK expects CoinGecko balances as numbers in token units.
    dailyFees.addCGToken(asset.coingeckoId, Number(formatUnits(amount, asset.decimals)), APP_FEES);
  }
}

async function fetch(options: FetchOptions) {
  const dailyFees = options.createBalances();

  if (options.chain === CHAIN.NEAR) {
    await addAppFees(options, dailyFees);
  } else if (options.chain === CHAIN.SOLANA) {
    const sql = getSqlFromFile('fees/stableflow/solana.sql', { day: options.dateString, wrapper: SOLANA_WRAPPER });
    const rows: { indexed: boolean; mint: string | null; amount: string | null; invalid_deposits: number | null }[] = await queryDuneSql(options, sql);
    assertDuneIndexed(options, rows);
    for (const { mint, amount, invalid_deposits } of rows) {
      if (invalid_deposits === null) continue; // The query returns a status row even on an empty day.
      if (!mint || Number(invalid_deposits) !== 0 || amount == null) throw new Error('StableFlow: invalid Solana wrapper deposit');
      dailyFees.add(mint, amount, CCTP_FEES);
    }
  } else {
    const config = chainConfig[options.chain];
    if (!config || !('wrapper' in config)) throw new Error(`StableFlow: missing CCTP configuration for ${options.chain}`);
    const { wrapper, usdc, maxBlockRange } = config;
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

  return { dailyFees, dailyRevenue: dailyFees.clone(), dailyProtocolRevenue: dailyFees.clone() };
}

const retainedFees = 'Fees StableFlow keeps from its CCTP bridge wrappers and NEAR Intents app fees.';
const breakdown = {
  [CCTP_FEES]: "USDC retained by StableFlow when a CCTP deposit is made. Excludes Circle's transfer fee and network gas.",
  [APP_FEES]: "Fees credited to StableFlow's 1Click affiliate account when a NEAR intent executes.",
};

const adapter: SimpleAdapter = {
  version: 1, // Dune runs once a day for Solana and NEAR.
  fetch,
  adapter: chainConfig,
  dependencies: [Dependencies.DUNE],
  doublecounted: true, // NEAR Intents already includes affiliate fees in its gross fees.
  methodology: { Fees: retainedFees, Revenue: retainedFees, ProtocolRevenue: retainedFees },
  breakdownMethodology: { Fees: breakdown, Revenue: breakdown, ProtocolRevenue: breakdown },
};

export default adapter;
