// import { FetchOptions, SimpleAdapter } from "../adapters/types";
// import { httpGet } from "../utils/fetchURL";

// const adapter: SimpleAdapter = {
//   version: 1,
//   adapter: {
//   },
// };

// const chains = [
//   "ethereum", "optimism", "base", "arbitrum", "polygon", "blast", "zora", "wc",
//   "ink", "soneium", "avax", "bsc", "unichain"
// ]

// chains.forEach(chain => adapter.adapter[chain] = { fetch: fetch as any })

// export default adapter;

// const dataCache = {} as any

// async function fetch(options: FetchOptions) {
//   switch (api.chain) {
//     case 'unichain': api.chainId = 130; break;
//   }
//   const endpoint = `https://interface.gateway.uniswap.org/v2/uniswap.explore.v1.ExploreStatsService/ExploreStats?connect=v1&encoding=json&message=%7B%22chainId%22%3A%22${api.chainId}%22%7D`

//   try {
//     if (!dataCache[endpoint]) dataCache[endpoint] = await httpGet(endpoint, {
//       headers: {
//         'origin': 'https://app.uniswap.org',
//       }
//     })
//     const res = await dataCache[endpoint]
//     const datapoint = res.stats.historicalProtocolVolume.Month.v4.find((i: any) => i.timestamp === startOfDay)

//     if (!datapoint) throw new Error('No datapoint found for given timestamp: ' + startOfDay)

//     let volumeUSD = datapoint.value

//     // remove bad data from farming/spaming trading
//     if (api.chain === 'bsc' && startOfDay === 1749340800) {
//       // 11B volume from KOGE - 0xe6DF05CE8C8301223373CF5B969AFCb1498c5528
//       volumeUSD -= 11_000_000_000
//     }

//     return { dailyVolume: volumeUSD }

//   } catch (e) {
//     api.log(`Uniswap v4: Failed to fetch data for ${api.chain}`)
//     return { dailyVolume: '0' }
//   }

// }

import * as sdk from "@defillama/sdk";
import { BaseAdapter, FetchOptions, SimpleAdapter } from "../adapters/types";
import { getCache, setCache } from "../helpers/cache";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from '../helpers/coreAssets.json';
import { queryDune } from "../helpers/dune";
import { getDexTokensBlacklisted } from "../helpers/lists";
import { METRIC } from "../helpers/metrics";
import { isCoreAsset } from "../helpers/prices";
import {
  getEstablishedTokens, getPhantomSwapKeys, getUniBurnRevenue, phantomSwapKey, uniBurnBreakdownMethodology, uniBurnMethodology, washDayStart, WASH_DUST_USD,
  WASH_MIN_TRADES, WASH_MIN_USD, WASH_TOP_EOA_MIN_TRADES, WASH_TOP_EOA_SHARE, WASH_TRADES_PER_EOA, WASH_USD_MIN_TRADES_PER_EOA, WASH_USD_PER_EOA,
} from "../helpers/uniswap";
import { formatAddress } from "../utils/utils";

interface IUniswapConfig {
  poolManager: string;
  positionManager: string;
  source: 'LOGS';
  start: string;
  blacklistPoolIds?: Array<string>;
  blacklistSenders?: Array<string>;
  blacklistSenderDeployers?: Array<string>;
  blacklistPoolDeployers?: Array<string>;
  blacklistTxTo?: Array<string>;
}

interface IPool {
  poolId: string;
  poolKey: string;
  currency0: string;
  currency1: string;
}

interface ISwapTotals {
  amount0: number;
  amount1: number;
  fee0: number;
  fee1: number;
}

const SwapEvent = 'event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)';
const ModifyLiquidityEvent = 'event ModifyLiquidity(bytes32 indexed id, address indexed sender, int24 tickLower, int24 tickUpper, int256 liquidityDelta, bytes32 salt)';
const InitializeEvent = 'event Initialize(bytes32 indexed id, address indexed currency0, address indexed currency1, uint24 fee, int24 tickSpacing, address hooks, uint160 sqrtPriceX96, int24 tick)';
const FunctionPoolKeys = 'function poolKeys(bytes25) view returns(address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks)';

const Configs: Record<string, IUniswapConfig> = {
  [CHAIN.ETHEREUM]: {
    poolManager: '0x000000000004444c5dc75cB358380D2e3dE08A90',
    positionManager: '0xbd216513d74c8cf14cf4747e6aaa6420ff64ee9e',
    source: 'LOGS',
    start: '2025-01-24',
    blacklistPoolIds: [
      '0x78f394840909614a7a1213503e4207d7e62f4a07af85561fc420e7ee6d22d6ce',
      '0xaf2ad381e7ea687d397077f93d4f71352247cc8975e0a96a15aff9d2ea19716e', //TARA/USDT
      '0xab3c835c894b0fabcf7d2f44a6322217deceb6b6e5f7b0a7706a9d085935539f', //TARA/USDC
      '0x3A1687AF1B8C0ABAA67BE1F17DF378CA69BDA27C2EEA008BCD7BF30A3D293EA0', //DOT/USDC
    ],
    blacklistTxTo: ['0xcc856ec1175464e6ddb101a9d34099f596c16c73'], // the Base operator below, since 2026-12-27
  },
  [CHAIN.UNICHAIN]: {
    poolManager: '0x1f98400000000000000000000000000000000004',
    positionManager: '0x4529a01c7a0410167c5740c487a8de60232617bf',
    source: 'LOGS',
    start: '2025-01-24',
  },
  [CHAIN.OPTIMISM]: {
    poolManager: '0x9a13f98cb987694c9f086b1f5eb990eea8264ec3',
    positionManager: '0x3c3ea4b57a46241e54610e5f022e5c45859a1017',
    source: 'LOGS',
    start: '2025-01-24',
  },
  [CHAIN.BASE]: {
    poolManager: '0x498581ff718922c3f8e6a244956af099b2652b2b',
    positionManager: '0x7c5f5a4bbd8fd63184577525326123b519429bdc',
    source: 'LOGS',
    start: '2025-01-24',
    // One operator's contracts: its wallets open the pools, hold their liquidity and trade in them, so the fees return to it.
    blacklistTxTo: [
      '0x987d5db84d105c1f49391af409cc34c6050fb1d0', // 2026-10-14, 2026-10-15 and 2026-12-03 to 2026-12-13
      '0x015810204645a126c9a928c61d3384d6efe6d22b', // since 2026-12-11
      '0xcc856ec1175464e6ddb101a9d34099f596c16c73', // since 2026-12-27
      '0xb4a1490b82a6102f093a655d121717bb42f7da39',
      '0xae3cb1bd566a87b8d663e2e567594dd6e5303597',
      '0xadbd859297f45fc90f5e27fe910a5a6d9ded2e59',
      // Other operators, same setup
      '0xe264430807f0b62688420ac17faad06b3ed40873', // its deployer's 0xf4ff6e74.. funded 194 of the liquidity wallets
      '0x0c1c68713d64e28aa2ed1a6ecef05c551d66eabb', // one sender funded 960 of its 965 trading wallets
      '0x987c68e7e84ffef3f9a8980aa6bb470b72ed9eb3', // same deployer as 0x0c1c6871..
    ],
  },
  [CHAIN.ARBITRUM]: {
    poolManager: '0x360e68faccca8ca495c1b759fd9eee466db9fb32',
    positionManager: '0xd88f38f930b7952f2db2432cb002e7abbf3dd869',
    source: 'LOGS',
    start: '2025-01-24',
    // USDai/USDC: one wallet (0x8fcc4875..) buys and sells ~$1,000 in turn up to 3,700 times a day and ends flat, $345M since 2026-06-26
    blacklistPoolIds: ['0xf4873a85b1a6824cb2364d87cebb96fe7ded5fc975b93faaf53e91eb835ef11f'],
  },
  [CHAIN.POLYGON]: {
    poolManager: '0x67366782805870060151383f4bbff9dab53e5cd6',
    positionManager: '0x1ec2ebf4f37e7363fdfe3551602425af0b3ceef9',
    source: 'LOGS',
    start: '2025-01-24',
  },
  [CHAIN.BLAST]: {
    poolManager: '0x1631559198a9e474033433b2958dabc135ab6446',
    source: 'LOGS',
    positionManager: '0x4ad2f4cca2682cbb5b950d660dd458a1d3f1baad',
    start: '2025-01-24',
  },
  [CHAIN.ZORA]: {
    poolManager: '0x0575338e4c17006ae181b47900a84404247ca30f',
    source: 'LOGS',
    positionManager: '0xf66c7b99e2040f0d9b326b3b7c152e9663543d63',
    start: '2025-01-24',
  },
  [CHAIN.WC]: {
    poolManager: '0xb1860d529182ac3bc1f51fa2abd56662b7d13f33',
    source: 'LOGS',
    positionManager: '0xc585e0f504613b5fbf874f21af14c65260fb41fa',
    start: '2025-01-24',
  },
  [CHAIN.INK]: {
    poolManager: '0x360e68faccca8ca495c1b759fd9eee466db9fb32',
    source: 'LOGS',
    positionManager: '0x1b35d13a2e2528f192637f14b05f0dc0e7deb566',
    start: '2025-01-29',
    // One deployer; its 0xf07b210c.. funded 7,487 of the 9,354 wallets trading through these two
    blacklistTxTo: [
      '0xd451ca013592ea1b90a1666f05864f6a28440f1c',
      '0xc841fb97a61111589ff7ced0451a8c9f752b692f',
    ],
    // Deploys the launchers and hooks of ~3,700 pools since 2026-12-25 and replaces them every few days. 99.9% of the volume is
    // the pool creators and ~120 wallets that each trade 100+ of the pools and end flat. Same operator as on X Layer below.
    blacklistPoolDeployers: ['0x2b8ba315062f35b3c34c3a651cc2dc4bd9ffdae7'],
  },
  [CHAIN.SONEIUM]: {
    poolManager: '0x360e68faccca8ca495c1b759fd9eee466db9fb32',
    source: 'LOGS',
    positionManager: '0x1b35d13a2e2528f192637f14b05f0dc0e7deb566',
    start: '2025-01-29',
  },
  [CHAIN.AVAX]: {
    poolManager: '0x06380c0e0912312b5150364b9dc4542ba0dbbc85',
    source: 'LOGS',
    positionManager: '0xb74b1f14d2754acfcbbe1a221023a5cf50ab8acd',
    start: '2025-01-24',
  },
  [CHAIN.BSC]: {
    poolManager: '0x28e2ea090877bf75740558f6bfb36a5ffee9e9df',
    source: 'LOGS',
    positionManager: '0x7a4a5c919ae2541aed11041a1aeee68f1287f95b',
    start: '2025-01-24',
    // Wallets that deploy a new router contract every few days for the same same-block round trips through the
    // USDT/USDC pools: $2.1B of volume since 2026-12-13. Other users of those pools are organic, so only swaps
    // sent by these wallets' contracts are skipped.
    blacklistSenderDeployers: [
      '0x5801e808c1a6febd2b697e7217c011e26703c332',
      '0x5a8b4ce875d389430d88e718b5107b311bf3aec9',
      '0xfa9d84063cf66cb4c22ccbfeb46bc501aba93347',
      '0xea2d91528dce13616152b893c570f28cb1d09c13', // since 2026-12-25
    ],
    // Same round trips since 2026-12-29. Its deployer also runs ordinary small contracts, so only this one is skipped.
    blacklistSenders: ['0xd57e1507254668fcf0f0fc63f0efa6a82588d13d'],
  },
  [CHAIN.MONAD]: {
    poolManager: '0x188d586ddcf52439676ca21a244753fa19f9ea8e',
    source: 'LOGS',
    positionManager: '0x5b7eC4a94fF9beDb700fb82aB09d5846972F4016',
    start: '2025-11-23',
  },
  [CHAIN.XLAYER]: {
    poolManager: '0x360E68faCcca8cA495c1B759Fd9EEe466db9FB32',
    source: 'LOGS',
    positionManager: '0xcf1eafc6928dc385a342e7c6491d371d2871458b',
    start: '2026-01-07',
    blacklistPoolDeployers: ['0x2d83eb8ec3fb55f8236888ed90b58a20e74a62cb'], // see Ink, since 2026-12-28
  },
  [CHAIN.CELO]: {
    poolManager: '0x288dc841a52fca2707c6947b3a777c5e56cd87bc',
    source: 'LOGS',
    positionManager: '0xf7965f3981e4d5bc383bfbcb61501763e9068ca9',
    start: '2025-08-22',
  },
  [CHAIN.MEGAETH]: {
    poolManager: '0xacb7e78fa05d562e0a5d3089ec896d57d057d38e',
    source: 'LOGS',
    positionManager: '0x9ae0921e981aaa7308f176f8d4f9129b9247c89d',
    start: '2026-01-30',
  },
  [CHAIN.TEMPO]: {
    poolManager: '0x33620f62c5b9b2086dd6b62f4a297a9f30347029',
    source: 'LOGS',
    positionManager: '0x3fc79444f8eacc1894775493ff3fa41f1e35ce11',
    start: '2026-02-24',
  },
  [CHAIN.ROBINHOOD]: {
    poolManager: '0x8366a39cc670b4001a1121b8f6a443a643e40951',
    positionManager: '0x58daec3116aae6d93017baaea7749052e8a04fa7',
    source: 'LOGS',
    start: '2026-01-01',
    // Wash-traded against liquidity owned by the pool creator, who gets the fees back:
    // $713M of volume and $6.4M of fees on 2026-10-02..2026-12-28.
    blacklistPoolIds: [
      '0x5291cfd042d8a771a510534ee31090bc4f4dc72724871e8f321aecfd12332a9a', // MOW/ETH, 1% fee
      '0x9393ffca63441abe27cb24cfe860dff25d276b85c60008332e91651a280406bd', // BLORB/ETH, 1% fee
      '0x4a11435798bc4dcba6308f8c8f3bed41c9cef8f05037abc0187b1023569b98cc', // HPHONE/ETH, 0.0001% fee
      '0x8468662bb6410e5e12c49459b563a8ac56be1295f2bb964f200c3852da49f1a2', // HINE/ETH, 0.0001% fee
    ],
    // Contracts whose operator funds the trading wallets, and for most of them the pools' liquidity wallets too
    blacklistTxTo: [
      '0xcc856ec1175464e6ddb101a9d34099f596c16c73', // the Base operator above, since 2026-12-28
      '0xd6d35b56237a05afd4cd7e441226fefc3f78c4e6', // 0xf341c935.. (same deployer) funded all 2,550 trading and 153 liquidity wallets
      '0x41a0efd33ecd5cd5855164d192b467834c40185a', // one sender funded 1,878 of 1,908 trading wallets within 10 minutes
      '0x1cbaf24d53fe930fce8eff149fa797d2611da149', // funded 839 liquidity wallets itself
      '0x64b0c90355123c5f518e8154b1f71add2ff3b18b', // 3,361 of 3,381 trading wallets funded within 8 minutes
      '0x80e49ed118b932d9538ec817ef8b29fbac31e080', // its deployer funded 1,447 trading wallets
      '0x7feb3ecbacbd0cc23ec46659d541636d58749a97', // same deployer as 0x80e49ed1..
      '0x85ce78329f7449fde7c46658bf646b1cedb59858', // same deployer as 0x80e49ed1..
      '0x75379d5d2ea4c98aeaa57f32e233707550ab03f0', // its deployer funded liquidity wallets
    ],
  },
  [CHAIN.ARC]: {
    poolManager: '0x8366a39cc670b4001a1121b8f6a443a643e40951',
    positionManager: '0x6049c9a0e26405c0985f9e3685c87d0ae917f82b',
    source: 'LOGS',
    start: '2026-05-28',
    blacklistTxTo: ['0x934412cf3a409f009e8c4cc546a4bc03c300e51f'], // funded all 100 trading and 413 liquidity wallets it used on 2026-12-23 to 2026-12-25
  },
  [CHAIN.ELYSIUM]: {
    poolManager: '0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1',
    positionManager: '0x1d1C51b9d07fD27d36412A2b66CC23D19Eb3E518',
    source: 'LOGS',
    start: '2026-11-03',
  },
  [CHAIN.LINEA]: {
    poolManager: '0x248083fb965359d82b06c1f5322480dcfc1ad857',
    positionManager: '0xddcad5775b2816a87495f207731b3571d7ee3c76',
    source: 'LOGS',
    start: '2026-02-19',
  },
}

// export const UNISWAP_V4_DUNE_QUERY = (fromTime: number, toTime: number) => {
//   return `
//     WITH transactions AS (
//       SELECT
//         swaps.chain AS chain,
//         pools.currency0 AS token,
//         ABS(swaps.amount0) AS amount,
//         ABS(swaps.amount0) * swaps.fee / 1000000 AS feeAmount
//       FROM uniswap_v4_multichain.poolmanager_evt_swap AS swaps
//       INNER JOIN uniswap_v4_multichain.poolmanager_evt_initialize AS pools
//         ON swaps.chain = pools.chain AND swaps.id = pools.id
//       WHERE
//         swaps.evt_block_time <= from_unixtime(${toTime}) AND swaps.evt_block_time >= from_unixtime(${fromTime})
//         AND (
//           (swaps.chain = 'ethereum' AND swaps.contract_address = 0x000000000004444c5dc75cb358380d2e3de08a90)
//           OR (swaps.chain = 'base' AND swaps.contract_address = 0x498581ff718922c3f8e6a244956af099b2652b2b)
//           OR (swaps.chain = 'unichain' AND swaps.contract_address = 0x1f98400000000000000000000000000000000004)
//           OR (swaps.chain = 'optimism' AND swaps.contract_address = 0x9a13f98cb987694c9f086b1f5eb990eea8264ec3)
//           OR (swaps.chain = 'arbitrum' AND swaps.contract_address = 0x360e68faccca8ca495c1b759fd9eee466db9fb32)
//           OR (swaps.chain = 'polygon' AND swaps.contract_address = 0x67366782805870060151383f4bbff9dab53e5cd6)
//           OR (swaps.chain = 'blast' AND swaps.contract_address = 0x1631559198a9e474033433b2958dabc135ab6446)
//           OR (swaps.chain = 'zora' AND swaps.contract_address = 0x0575338e4c17006ae181b47900a84404247ca30f)
//           OR (swaps.chain = 'worldchain' AND swaps.contract_address = 0xb1860d529182ac3bc1f51fa2abd56662b7d13f33)
//           OR (swaps.chain = 'ink' AND swaps.contract_address = 0x360e68faccca8ca495c1b759fd9eee466db9fb32)
//           OR (swaps.chain = 'avalanche_c' AND swaps.contract_address = 0x06380c0e0912312b5150364b9dc4542ba0dbbc85)
//           OR (swaps.chain = 'bnb' AND swaps.contract_address = 0x28e2ea090877bf75740558f6bfb36a5ffee9e9df)
//         )
//     )
//     SELECT
//       chain,
//       token,
//       SUM(amount) AS totalSwapAmount,
//       SUM(feeAmount) AS totalSwapFee
//     FROM transactions
//     GROUP BY chain, token
//   `;
// }

// async function prefetchWithDune(options: FetchOptions) {
//   return await queryDune('3996608',{
//     fullQuery: UNISWAP_V4_DUNE_QUERY(options.fromTimestamp, options.toTimestamp),
//   });
// }

function getPoolKey(poolId: string): string {
  return poolId.slice(0, 52);
}

// No indexer coverage and RPCs capped at 100,000 blocks or less per getLogs, so full-history lookups can't finish.
const CHAINS_WITHOUT_POOL_LOOKUP = new Set<string>([CHAIN.ZORA, CHAIN.WC, CHAIN.INK, CHAIN.CELO, CHAIN.TEMPO, CHAIN.ARC]);

// Pools created outside Uniswap's PositionManager (mostly launchpad hooks) have no poolKeys entry there,
// so their currencies come from the PoolManager's one-time Initialize event.
async function getUnregisteredPoolCurrencies(options: FetchOptions, poolManager: string, poolIds: string[]): Promise<Record<string, [string, string]>> {
  const { chain } = options;
  if (!poolIds.length || CHAINS_WITHOUT_POOL_LOOKUP.has(chain)) return {};

  const cacheKey = 'uniswap-v4-unregistered-pools';
  const currencies = await getCache(cacheKey, chain);
  const getMissingIds = () => poolIds.filter(id => !currencies[id]);
  const getRequested = () => Object.fromEntries(poolIds.map(id => [id, currencies[id]]));
  if (!getMissingIds().length) return getRequested();

  const lookupPool = async (id: string) => {
    const [pool] = await sdk.getEventLogs({
      chain,
      target: poolManager,
      eventAbi: InitializeEvent,
      extraTopics: [id],
      fromBlock: 1,
      toBlock: Number(options.toApi.block),
      onlyArgs: true,
      skipCache: true,
      onlyIndexer: sdk.indexer.isIndexerEnabled(chain),
    });
    if (pool) currencies[id] = [pool.currency0, pool.currency1];
  };
  const maxAttempts = 3;
  for (let attempt = 0; attempt < maxAttempts && getMissingIds().length; attempt++) {
    await sdk.util.runInPromisePool({ items: getMissingIds(), concurrency: 10, permitFailure: true, processor: lookupPool });
  }
  await setCache(cacheKey, chain, currencies);

  const unresolved = getMissingIds().length;
  if (unresolved) throw new Error(`Uniswap v4: ${unresolved} pools without currencies on ${chain}`);
  return getRequested();
}

// Wash-trading filter. The scam here is a fake-ticker token (several unrelated
// contracts all called "OpenAI"/"Claude") paired against real USDC, churned by a
// handful of bots for a day or two, then rugged. The core-asset pricing from
// #8376 actively validates them because the USDC leg is genuine, so each lands
// ~$150M of fake volume. Flags 19.1% of v4 volume over 30d, 78.9% on Base.
// Thresholds live in helpers/uniswap.ts.
//
// Turnover, the Swap log's `sender`, and repeated trade sizes were all measured
// and none separate wash from a hot memecoin launch - only EOA concentration
// does, which needs tx.from, hence Dune. Concentration alone also can't tell
// wash from MM/relayer churn on a real token, so flagged pools whose sides are
// all established (core asset or CoinGecko-listed) are spared, and tests A and B
// skip priced-but-dust pools (creator-coin bot churn) - see helpers/uniswap.ts.
//
// Live, a pool only trips once it clears the daily floor, so its first hours can
// still land; refilling the day drops them.

// Pools outside the PositionManager also attract washing by a few wallets making large trades in a new 0%-fee pool,
// too few trades for the shared thresholds, so they count only once this many wallets traded them that day.
// Wallet counts come from raw swaps, which reach Dune within minutes; dex.trades USD lags about an hour.
const UNREGISTERED_POOL_MIN_WALLETS = 20;

// Share of a pool's daily currency0 through blacklistTxTo that drops the whole pool.
// Until 2026-12-27 the operator on Base sold through the public router, so its contracts carry only about half of a pool's volume.
const BLACKLIST_TX_TO_SHARE = 0.25;

// First contract of the blacklistPoolDeployers. Bounds the Dune scans, move it back when adding an older deployer.
const POOL_DEPLOYERS_SINCE = '2026-12-25';

// uniswap_v4_multichain's own chain slugs. Chains absent from Dune (zora,
// blast, soneium, megaeth) simply get no filter.
const DUNE_CHAIN: Record<string, string> = {
  [CHAIN.ETHEREUM]: 'ethereum',
  [CHAIN.BASE]: 'base',
  [CHAIN.ARBITRUM]: 'arbitrum',
  [CHAIN.OPTIMISM]: 'optimism',
  [CHAIN.POLYGON]: 'polygon',
  [CHAIN.BSC]: 'bnb',
  [CHAIN.AVAX]: 'avalanche_c',
  [CHAIN.UNICHAIN]: 'unichain',
  [CHAIN.WC]: 'worldchain',
  [CHAIN.INK]: 'ink',
  [CHAIN.CELO]: 'celo',
  [CHAIN.XLAYER]: 'xlayer',
  [CHAIN.MONAD]: 'monad',
  [CHAIN.TEMPO]: 'tempo',
  [CHAIN.ROBINHOOD]: 'robinhood',
  [CHAIN.ARC]: 'arc',
};

// Counts come from raw Swap events because dex.trades misses ~7% of pool-days
// (anything it can't price); USD comes from dex.trades, where `maker` is the v4
// pool id. Lets a Dune failure throw - reporting unfiltered would republish the
// wash volume as real.
const prefetch: any = async (options: FetchOptions) => {
  const dayStart = washDayStart(options);
  const chains = Object.values(DUNE_CHAIN).map(c => `'${c}'`).join(',');
  const isBlacklistedTxTo = Object.entries(Configs).filter(([, config]) => config.blacklistTxTo)
    .map(([chain, config]) => `(chain = '${DUNE_CHAIN[chain]}' AND evt_tx_to IN (${config.blacklistTxTo!.join(',')}))`).join(' OR ') || 'false';
  const poolDeployerContracts = Object.entries(Configs).filter(([, config]) => config.blacklistPoolDeployers)
    .map(([chain, config]) => `SELECT '${DUNE_CHAIN[chain]}' AS chain, t.address
      FROM ${DUNE_CHAIN[chain]}.transactions x JOIN ${DUNE_CHAIN[chain]}.creation_traces t ON t.tx_hash = x.hash
      WHERE x."from" IN (${config.blacklistPoolDeployers!.join(',')})
        AND x.block_time >= TIMESTAMP '${POOL_DEPLOYERS_SINCE}' AND t.block_time >= TIMESTAMP '${POOL_DEPLOYERS_SINCE}'`).join(' UNION ALL ');
  const fullQuery = `
    WITH operator_pools AS (
      SELECT DISTINCT i.chain, i.id
      FROM uniswap_v4_multichain.poolmanager_evt_initialize i
      JOIN (${poolDeployerContracts}) c ON c.chain = i.chain AND c.address IN (i.hooks, i.evt_tx_to)
      WHERE i.evt_block_time >= TIMESTAMP '${POOL_DEPLOYERS_SINCE}'
    ),
    eoa_ev AS (
      SELECT chain, id, evt_tx_from, COUNT(*) AS trades,
        SUM(CAST(ABS(amount0) AS DOUBLE)) AS amount0, SUM(CAST(ABS(amount1) AS DOUBLE)) AS amount1,
        SUM(IF(${isBlacklistedTxTo}, CAST(ABS(amount0) AS DOUBLE), 0)) AS blacklisted_amount0
      FROM uniswap_v4_multichain.poolmanager_evt_swap
      WHERE chain IN (${chains})
        AND evt_block_time >= from_unixtime(${dayStart})
        AND evt_block_time < from_unixtime(${dayStart + 86400})
      GROUP BY chain, id, evt_tx_from
    ),
    ev AS (
      SELECT chain, id, SUM(trades) AS trades, COUNT(evt_tx_from) AS eoas,
        MAX_BY(trades, amount0) AS top_eoa_trades,
        LEAST(MAX(amount0) / NULLIF(SUM(amount0), 0), MAX_BY(amount1, amount0) / NULLIF(SUM(amount1), 0)) AS top_eoa_share,
        SUM(blacklisted_amount0) > ${BLACKLIST_TX_TO_SHARE} * SUM(amount0) AS is_blacklisted
      FROM eoa_ev
      GROUP BY chain, id
    ),
    usd AS (
      SELECT blockchain, maker, SUM(amount_usd) AS usd
      FROM dex.trades
      WHERE blockchain IN (${chains})
        AND project = 'uniswap'
        AND version = '4'
        AND block_time >= from_unixtime(${dayStart})
        AND block_time < from_unixtime(${dayStart + 86400})
      GROUP BY blockchain, maker
    )
    SELECT ev.chain, CAST(ev.id AS VARCHAR) AS id, ev.eoas, ev.is_blacklisted OR op.id IS NOT NULL OR (((
      ev.trades >= ${WASH_MIN_TRADES}
      AND ev.trades / CAST(ev.eoas AS DOUBLE) >= ${WASH_TRADES_PER_EOA}
    ) OR (
      COALESCE(u.usd, 0) >= ${WASH_MIN_USD}
      AND COALESCE(u.usd, 0) / CAST(ev.eoas AS DOUBLE) >= ${WASH_USD_PER_EOA}
      AND ev.trades / CAST(ev.eoas AS DOUBLE) >= ${WASH_USD_MIN_TRADES_PER_EOA}
    ))
    -- A and B skip priced-but-dust pools; NULL usd (unpriced by Dune) stays flagged
    AND NOT (u.usd IS NOT NULL AND u.usd < ${WASH_DUST_USD})) OR (
      -- test C: raw amounts and no dust guard, so it works before dex.trades has the pool's USD
      ev.trades >= ${WASH_MIN_TRADES}
      AND ev.top_eoa_share >= ${WASH_TOP_EOA_SHARE}
      AND ev.top_eoa_trades >= ${WASH_TOP_EOA_MIN_TRADES}
    ) AS is_wash
    FROM ev
    LEFT JOIN usd u ON u.blockchain = ev.chain AND u.maker = ev.id
    LEFT JOIN operator_pools op ON op.chain = ev.chain AND op.id = ev.id
    WHERE ev.eoas >= ${UNREGISTERED_POOL_MIN_WALLETS} OR ev.trades >= ${WASH_USD_MIN_TRADES_PER_EOA} OR ev.is_blacklisted OR op.id IS NOT NULL`;

  const deployers = Object.entries(Configs).filter(([, config]) => config.blacklistSenderDeployers);
  const deployersQuery = deployers.map(([chain, config]) => `SELECT '${chain}' AS chain, CAST(address AS VARCHAR) AS address
    FROM ${DUNE_CHAIN[chain]}.creation_traces WHERE "from" IN (${config.blacklistSenderDeployers!.join(',')})`).join(' UNION ALL ');
  // extraUIDKey keeps DUNE_BULK_MODE from UNION ALLing the two different-shaped queries
  const [rows, senders]: any[][] = await Promise.all([
    queryDune('3996608', { fullQuery }, options),
    queryDune('3996608', { fullQuery: deployersQuery }, options, { extraUIDKey: 'senders' }),
  ]);
  const skipSenders: Record<string, Set<string>> = {};
  for (const { chain, address } of senders) (skipSenders[chain] ??= new Set()).add(String(address).toLowerCase());
  for (const [chain] of deployers) if (!skipSenders[chain]) throw new Error(`Uniswap v4: no contracts found for the blacklisted deployers on ${chain}`);
  const washPools: Record<string, Set<string>> = {};
  const broadPools: Record<string, Set<string>> = {};
  for (const row of rows) {
    if (!row.chain || !row.id) continue;
    const id = String(row.id).toLowerCase();
    if (row.is_wash) (washPools[row.chain] ??= new Set()).add(id);
    if (Number(row.eoas) >= UNREGISTERED_POOL_MIN_WALLETS) (broadPools[row.chain] ??= new Set()).add(id);
  }
  return { washPools, broadPools, skipSenders };
}

// Sums the swaps per pool about an hour of blocks at a time, a busy chain's full day of logs does not fit in memory.
// A tx never spans two block ranges, so the per-tx phantom check still sees all of its swaps.
async function getSwapTotals(options: FetchOptions, config: IUniswapConfig): Promise<Record<string, ISwapTotals>> {
  const skipSenders = new Set<string>([...(options.preFetchedResults?.skipSenders?.[options.chain] ?? []), ...(config.blacklistSenders ?? [])]);
  const skipPools = new Set((config.blacklistPoolIds ?? []).map(i => i.toLowerCase()));
  const totals: Record<string, ISwapTotals> = {};
  const lastBlock = Number(options.toApi.block);
  const firstBlock = Number(await options.getFromBlock());
  const hours = Math.max(1, Math.round((options.toTimestamp - options.fromTimestamp) / 3600));
  const step = Math.max(1, Math.ceil((lastBlock - firstBlock + 1) / hours));

  for (let fromBlock = firstBlock; fromBlock <= lastBlock; fromBlock += step) {
    const logParams = {
      chain: options.chain,
      target: config.poolManager,
      fromBlock,
      toBlock: Math.min(fromBlock + step - 1, lastBlock),
      maxBlockRange: 10000,
      onlyArgs: false, // tx hash needed to group a tx's swaps per pool
    };
    const [swapLogs, liquidityLogs] = await Promise.all([
      sdk.getEventLogs({ ...logParams, eventAbi: SwapEvent }),
      sdk.getEventLogs({ ...logParams, eventAbi: ModifyLiquidityEvent }),
    ]);
    // swaps the singleton settled with no tokens changing hands - see getPhantomSwapKeys
    const phantom = getPhantomSwapKeys(swapLogs, liquidityLogs);

    for (const log of swapLogs) {
      const { id, sender, amount0, amount1, fee } = log.args;
      if (skipPools.has(String(id).toLowerCase()) || skipSenders.has(String(sender).toLowerCase()) || phantom.has(phantomSwapKey(log))) continue;
      const pool = totals[id] ??= { amount0: 0, amount1: 0, fee0: 0, fee1: 0 };
      const abs0 = Math.abs(Number(amount0)), abs1 = Math.abs(Number(amount1)), feeRate = Number(fee) / 1e6;
      pool.amount0 += abs0;
      pool.amount1 += abs1;
      pool.fee0 += abs0 * feeRate;
      pool.fee1 += abs1 * feeRate;
    }
  }
  return totals;
}

async function fetch(options: FetchOptions) {
  const dailyFees = options.createBalances()
  const dailyVolume = options.createBalances()

  const config = Configs[options.chain];
  if (!config) {
    throw Error(`config not found for chain ${options.chain}`);
  }

  if (config.source === 'LOGS') {
    const swapTotals = await getSwapTotals(options, config);
    const poolIds = Object.keys(swapTotals);

    if (poolIds.length > 0) {
      const pools: { [key: string]: IPool } = {}

      // query pools info
      const poolKeys = await options.api.multiCall({
        abi: FunctionPoolKeys,
        calls: poolIds.map(poolId => {
          return {
            target: config.positionManager,
            params: [getPoolKey(poolId)],
          }
        }),
        permitFailure: true,
      })

      const isRegistered = (key: any) => key && (key.currency0 !== ADDRESSES.null || key.currency1 !== ADDRESSES.null)
      const duneChain = DUNE_CHAIN[options.chain]
      const broadPools = options.preFetchedResults?.broadPools?.[duneChain]
      const isBroad = (id: string) => !duneChain || broadPools?.has(id.toLowerCase())
      const unregisteredIds = poolIds.filter((id, i) => !isRegistered(poolKeys[i]) && isBroad(id))
      const unregisteredCurrencies = await getUnregisteredPoolCurrencies(options, config.poolManager, unregisteredIds)

      poolIds.forEach((poolId, i) => {
        const [currency0, currency1] = isRegistered(poolKeys[i])
          ? [poolKeys[i].currency0, poolKeys[i].currency1]
          : unregisteredCurrencies[poolId] ?? []
        if (!currency0) return
        pools[poolId] = { poolId, poolKey: getPoolKey(poolId), currency0: String(currency0), currency1: String(currency1) }
      })

      const blacklistTokens = new Set(await getDexTokensBlacklisted(options))
      const washPools = options.preFetchedResults?.washPools?.[duneChain]
      // flagged pools whose sides are all established (core or CG-listed) are
      // spared - one batched price lookup, see getEstablishedTokens
      let establishedTokens = new Set<string>()
      if (washPools?.size) {
        const flaggedTokens = Object.values(pools)
          .filter(p => washPools.has(p.poolId.toLowerCase()))
          .flatMap(p => [p.currency0, p.currency1])
        if (flaggedTokens.length) establishedTokens = await getEstablishedTokens(options.chain, flaggedTokens)
      }
      for (const { poolId, currency0, currency1 } of Object.values(pools)) {
        if (blacklistTokens.has(formatAddress(currency0)) || blacklistTokens.has(formatAddress(currency1))) {
          continue;
        }

        if (washPools?.has(poolId.toLowerCase())
          && !(establishedTokens.has(currency0.toLowerCase()) && establishedTokens.has(currency1.toLowerCase()))) {
          continue;
        }

        // price via the native coin (currency0 is the zero address in native pools)
        // or a core asset where possible, so long-tail tokens with thin liquidity
        // don't set the USD value - same preference addOneToken applies for v2/v3
        const useToken0 = currency0 === ADDRESSES.null || isCoreAsset(options.chain, currency0) || !isCoreAsset(options.chain, currency1)
        const token = useToken0 ? currency0 : currency1
        const { amount0, amount1, fee0, fee1 } = swapTotals[poolId]
        dailyFees.add(token, useToken0 ? fee0 : fee1, METRIC.SWAP_FEES)
        dailyVolume.add(token, useToken0 ? amount0 : amount1)
      }
    }
  }

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees,
    ...(await getUniBurnRevenue(options, 'v4', dailyFees)),
  }
}

const adapter: SimpleAdapter = {
  note: "Changes to this adapter's revenue methodology require further approval before merging: a Trueo market depends on this data.",
  version: 2,
  pullHourly: true,
  adapter: {},
  prefetch,
  methodology: {
    Volume: 'Swap volume, excluding wash trading and swaps settled with no tokens changing hands.',
    Fees: 'Swap fees paid by users, excluding wash trading and swaps settled with no tokens changing hands.',
    UserFees: 'Swap fees paid by users, excluding wash trading and swaps settled with no tokens changing hands.',
    ProtocolRevenue: 'Protocol makes no revenue.',
    ...uniBurnMethodology('v4'),
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.SWAP_FEES]: 'Swap fees paid by users, excluding wash trading and swaps settled with no tokens changing hands.',
    },
    UserFees: {
      [METRIC.SWAP_FEES]: 'Swap fees paid by users, excluding wash trading and swaps settled with no tokens changing hands.',
    },
    ...uniBurnBreakdownMethodology('v4'),
  },
  // burns land in lumps (2,000-4,000 UNI per release), so the burn share of an hourly window can exceed its swap fees and push supply side negative
  allowNegativeValue: true,
  fetch,
};

for (const [chain, config] of Object.entries(Configs)) {
  (adapter.adapter as BaseAdapter)[chain] = {
    start: config.start,
  }
}

export default adapter;
