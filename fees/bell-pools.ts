import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";

// Legacy stack: earlier BELL pools deployed on BELL's separate PoolManager on Robinhood Chain.
// PoolManager: https://github.com/belldex/bell/blob/main/evidence/deploy/mainnet-4663.json
const POOL_MANAGER = "0x8b26FEfa276860592D45114Cb30B335DdDd87B56";
// Canonical Uniswap v4 PoolManager on Robinhood Chain for BELL v7.1 shared-hook pools:
// https://github.com/belldex/bell/blob/main/deployments/v7/mainnet-4663.json
const CANONICAL_POOL_MANAGER = "0x8366a39CC670B4001A1121B8F6A443A643e40951";
const V7_HOOK = "0xD43DaE57533E3623bE30eBe4B5806C3BB8d5eCC0";
const V7_FACTORY = "0x1564ebA555b7a55FFd9A475bdB609fCf21065C84";
const V7_FROM_BLOCK = 140142000;
// USDG on Robinhood Chain, the token the pool creation fee is paid in: https://github.com/belldex/bell/blob/main/evidence/revenue/proof.json ("usdg")
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
// Block the legacy BELL PoolManager was deployed at (31 October 2026); no BELL pool can be older than it.
const FROM_BLOCK = 102269278;
// Legacy BELL pool factories: https://github.com/belldex/bell/blob/main/evidence/revenue/proof.json ("factories")
const LEGACY_FACTORIES = [
  "0x242fc7068cfa0616e95471bf7de82fbae84ff7fb",
  "0x2fcd196c50e348fbfe48a9d2a10776eee70d49a2",
  "0x5bf1aa3913c59215ea90a3fb9482bf6f32d8152b",
  "0xed367cd54af9eafa0e7512555f5f8bf77a0a2090",
  "0xf677edc6346be53686e6dd42374a744cab9d0a5b",
  "0x675482e99a5f3c848c7d8e22c68c593bd70a6f02",
  "0x7bd927dbe86fe403463e543cad2804386b66e730",
  "0xdc830f83d4f7cd13e24a8f512c0fbf92ea5228a8",
  "0xcf3e5c2ae1915631055ca47aaf353f4d2743af50",
  "0xf6b38e322ce6d8f9f836921278e13ae55f525569",
  "0x86e770e2f2b7fb9511bc5901dcdec12e0b916a91",
];
const ALL_FACTORIES = [...LEGACY_FACTORIES, V7_FACTORY];
// Upstairs settlement v1: https://github.com/belldex/bell/blob/main/evidence/deploy/upstairs-4663.json
// Upstairs settlement v1.1: https://github.com/belldex/bell/blob/main/evidence/v5/upstairs-v11-4663.json
const UPSTAIRS = ["0x4896301b7c1977388b4d2bb518ff119c9c10e530", "0x248e8efeb271627ea704e0468d17a6c9e9d53a23"];

const poolCreated = "event PoolCreated(address indexed hook, bytes32 indexed poolId, bytes32 configHash, address indexed creator, address recipient)";
const initialize = "event Initialize(bytes32 indexed id, address indexed currency0, address indexed currency1, uint24 fee, int24 tickSpacing, address hooks, uint160 sqrtPriceX96, int24 tick)";
const swap = "event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)";
const serviceFee = "event ServiceFeePaid(address indexed creator, address indexed token, uint128 amount, address recipient)";
const blockPrint = "event BlockPrint(address indexed stockToken, address indexed maker, address indexed taker, bool makerSells, uint256 stockAmount, uint256 price, uint256 referencePrice, uint8 session, uint256 feeUsdg)";

const POOL_SERVICE = "Pool Creation Fees";
const BLOCK_FEES = "Upstairs Block Fees";

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  // Legacy pools on BELL's separate PoolManager
  const legacyCreated = await options.getLogs({ targets: LEGACY_FACTORIES, eventAbi: poolCreated, fromBlock: FROM_BLOCK, cacheInCloud: true });
  const legacyIds = new Set(legacyCreated.map((log: any) => log.poolId.toLowerCase()));
  const legacyInit = await options.getLogs({ target: POOL_MANAGER, eventAbi: initialize, fromBlock: FROM_BLOCK, cacheInCloud: true });
  const pools: Record<string, any> = {};
  for (const log of legacyInit) if (legacyIds.has(log.id.toLowerCase())) pools[log.id.toLowerCase()] = log;

  // BELL v7.1 shared-hook pools on canonical Uniswap v4 PoolManager
  const v7Created = await options.getLogs({ target: V7_FACTORY, eventAbi: poolCreated, fromBlock: V7_FROM_BLOCK, cacheInCloud: true });
  const v7Ids = new Set(v7Created.map((log: any) => log.poolId.toLowerCase()));
  if (v7Ids.size > 0) {
    const v7Init = await options.getLogs({ target: CANONICAL_POOL_MANAGER, eventAbi: initialize, fromBlock: V7_FROM_BLOCK, cacheInCloud: true });
    for (const log of v7Init) {
      if (v7Ids.has(log.id.toLowerCase()) && log.hooks.toLowerCase() === V7_HOOK.toLowerCase()) {
        pools[log.id.toLowerCase()] = log;
      }
    }
  }

  const [legacySwaps, v7Swaps] = await Promise.all([
    options.getLogs({ target: POOL_MANAGER, eventAbi: swap }),
    v7Ids.size > 0 ? options.getLogs({ target: CANONICAL_POOL_MANAGER, eventAbi: swap }) : Promise.resolve([]),
  ]);
  for (const log of [...legacySwaps, ...v7Swaps]) {
    const pool = pools[log.id.toLowerCase()];
    if (!pool) continue;
    // The swapper's negative delta is the input; the LP fee is taken from it (Uniswap v4 fee unit: 1e6 = 100%).
    const zeroForOne = BigInt(log.amount0) < 0n;
    const input = -BigInt(zeroForOne ? log.amount0 : log.amount1);
    const fee = (input * BigInt(log.fee)) / 1_000_000n;
    const token = zeroForOne ? pool.currency0 : pool.currency1;
    dailyFees.add(token, fee, METRIC.SWAP_FEES);
    dailySupplySideRevenue.add(token, fee, METRIC.LP_FEES);
  }

  const services = await options.getLogs({ targets: ALL_FACTORIES, eventAbi: serviceFee });
  for (const log of services) {
    if (log.token.toLowerCase() !== USDG.toLowerCase()) continue;
    dailyFees.add(USDG, log.amount, POOL_SERVICE);
    dailyRevenue.add(USDG, log.amount, POOL_SERVICE);
  }

  const blocks = await options.getLogs({ targets: UPSTAIRS, eventAbi: blockPrint });
  for (const log of blocks) {
    dailyFees.add(USDG, log.feeUsdg, BLOCK_FEES);
    dailyRevenue.add(USDG, log.feeUsdg, BLOCK_FEES);
  }

  return { dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue, dailySupplySideRevenue };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ROBINHOOD],
  start: "2026-11-02",
  methodology: {
    Fees: "Swap fees in pools created by BELL factories, plus the flat pool creation fee and Upstairs block fees.",
    Revenue: "Only what BELL receives: the pool creation fee and Upstairs block fees. Swap fees go to liquidity providers.",
    ProtocolRevenue: "Only what BELL receives: the pool creation fee and Upstairs block fees.",
    SupplySideRevenue: "Swap fees, which go to liquidity providers.",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.SWAP_FEES]: "LP fees come from the fee field of each Swap event. Uniswap v4 also reports eligible v7.1 swaps on Robinhood Chain's canonical PoolManager. This overlap excludes legacy swaps, pool creation fees and Upstairs block fees.",
      [POOL_SERVICE]: "Flat 49 USDG paid to create a pool.",
      [BLOCK_FEES]: "Fee on Upstairs block settlements.",
    },
    Revenue: { [POOL_SERVICE]: "Flat 49 USDG paid to create a pool.", [BLOCK_FEES]: "Fee on Upstairs block settlements." },
    ProtocolRevenue: { [POOL_SERVICE]: "Flat 49 USDG paid to create a pool.", [BLOCK_FEES]: "Fee on Upstairs block settlements." },
    SupplySideRevenue: { [METRIC.LP_FEES]: "Swap fees kept by liquidity providers." },
  },
};

export default adapter;
