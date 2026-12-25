import { FetchOptions, SimpleAdapter } from "../adapters/types";
import ADDRESSES from "../helpers/coreAssets.json";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";
import { addOneToken } from "../helpers/prices";

const POOL_MANAGERS = [
  "0x8b26FEfa276860592D45114Cb30B335DdDd87B56", // BELL's own PoolManager: https://github.com/belldex/bell/blob/main/evidence/deploy/mainnet-4663.json
  "0x8366a39CC670B4001A1121B8F6A443A643e40951", // Uniswap v4's canonical PoolManager, used by BELL v7.1 pools
];
const FACTORIES = [
  // BELL pool factories: https://github.com/belldex/bell/blob/main/evidence/revenue/proof.json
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
  "0x1564ebA555b7a55FFd9A475bdB609fCf21065C84", // BELL v7.1 factory: https://github.com/belldex/bell/blob/main/deployments/v7/mainnet-4663.json
];
const UPSTAIRS = [
  "0x4896301b7c1977388b4d2bb518ff119c9c10e530", // https://github.com/belldex/bell/blob/main/evidence/deploy/upstairs-4663.json
  "0x248e8efeb271627ea704e0468d17a6c9e9d53a23", // https://github.com/belldex/bell/blob/main/evidence/v5/upstairs-v11-4663.json
];
const FROM_BLOCK = 102269278; // BELL PoolManager deploy block

const POOL_CREATED_EVENT = "event PoolCreated(address indexed hook, bytes32 indexed poolId, bytes32 configHash, address indexed creator, address recipient)";
const INITIALIZE_EVENT = "event Initialize(bytes32 indexed id, address indexed currency0, address indexed currency1, uint24 fee, int24 tickSpacing, address hooks, uint160 sqrtPriceX96, int24 tick)";
const SWAP_EVENT = "event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)";
const SERVICE_FEE_PAID_EVENT = "event ServiceFeePaid(address indexed creator, address indexed token, uint128 amount, address recipient)";
const BLOCK_PRINT_EVENT = "event BlockPrint(address indexed stockToken, address indexed maker, address indexed taker, bool makerSells, uint256 stockAmount, uint256 price, uint256 referencePrice, uint8 session, uint256 feeUsdg)";
const INITIALIZE_TOPIC = "0xdd466e674ea557f56295e2d0218a125ea4b4f0f6f3307b95f85e6110838d6438";
const SWAP_TOPIC = "0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f";

const POOL_CREATION_FEES = "Pool Creation Fees";
const UPSTAIRS_BLOCK_FEES = "Upstairs Block Fees";

const abs = (x: bigint) => (x < 0n ? -x : x);

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const created = await options.getLogs({ targets: FACTORIES, eventAbi: POOL_CREATED_EVENT, fromBlock: FROM_BLOCK, cacheInCloud: true });
  const poolIds = created.map((log: any) => log.poolId);
  // an empty pool-id filter would match every swap on the canonical PoolManager
  if (poolIds.length) {
    const initialized = await options.getLogs({ targets: POOL_MANAGERS, eventAbi: INITIALIZE_EVENT, topics: [INITIALIZE_TOPIC, poolIds] as any, fromBlock: FROM_BLOCK, cacheInCloud: true });
    const pools: Record<string, any> = {};
    for (const log of initialized) pools[log.id.toLowerCase()] = log;

    const swaps = await options.getLogs({ targets: POOL_MANAGERS, eventAbi: SWAP_EVENT, topics: [SWAP_TOPIC, poolIds] as any });
    for (const swap of swaps) {
      const { currency0, currency1 } = pools[swap.id.toLowerCase()];
      const amount0 = abs(BigInt(swap.amount0));
      const amount1 = abs(BigInt(swap.amount1));
      const fee0 = amount0 * BigInt(swap.fee) / 1_000_000n;
      const fee1 = amount1 * BigInt(swap.fee) / 1_000_000n;
      addOneToken({ balances: dailyVolume, token0: currency0, amount0, token1: currency1, amount1 });
      addOneToken({ balances: dailyFees, token0: currency0, amount0: fee0, token1: currency1, amount1: fee1, label: METRIC.SWAP_FEES });
      addOneToken({ balances: dailySupplySideRevenue, token0: currency0, amount0: fee0, token1: currency1, amount1: fee1, label: METRIC.LP_FEES });
    }
  }

  const creationFees = await options.getLogs({ targets: FACTORIES, eventAbi: SERVICE_FEE_PAID_EVENT });
  for (const log of creationFees) {
    dailyFees.add(log.token, log.amount, POOL_CREATION_FEES);
    dailyRevenue.add(log.token, log.amount, POOL_CREATION_FEES);
  }

  const blockTrades = await options.getLogs({ targets: UPSTAIRS, eventAbi: BLOCK_PRINT_EVENT });
  for (const log of blockTrades) {
    dailyFees.add(ADDRESSES.robinhood.USDG, log.feeUsdg, UPSTAIRS_BLOCK_FEES);
    dailyRevenue.add(ADDRESSES.robinhood.USDG, log.feeUsdg, UPSTAIRS_BLOCK_FEES);
  }

  return { dailyVolume, dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue.clone(), dailySupplySideRevenue };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ROBINHOOD],
  start: "2026-11-02",
  doublecounted: true, // most volume is in v7.1 pools on Uniswap v4's canonical PoolManager, also counted by dexs/uniswap-v4.ts
  methodology: {
    Volume: "Value of tokens swapped in pools created by BELL's pool factories.",
    Fees: "Swap fees paid by traders in BELL pools, the fee paid to create a BELL pool, and fees on Upstairs block trades.",
    Revenue: "Pool creation fees and Upstairs block trade fees, kept by BELL. Swap fees go to liquidity providers.",
    ProtocolRevenue: "Pool creation fees and Upstairs block trade fees, kept by BELL.",
    SupplySideRevenue: "All swap fees paid by traders go to liquidity providers.",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.SWAP_FEES]: "Swap fees paid by traders, at each pool's dynamic fee rate.",
      [POOL_CREATION_FEES]: "Flat USDG fee paid to create a BELL pool.",
      [UPSTAIRS_BLOCK_FEES]: "Fee paid on block trades of stock tokens settled through Upstairs.",
    },
    Revenue: {
      [POOL_CREATION_FEES]: "Pool creation fees kept by BELL.",
      [UPSTAIRS_BLOCK_FEES]: "Upstairs block trade fees kept by BELL.",
    },
    ProtocolRevenue: {
      [POOL_CREATION_FEES]: "Pool creation fees kept by BELL.",
      [UPSTAIRS_BLOCK_FEES]: "Upstairs block trade fees kept by BELL.",
    },
    SupplySideRevenue: { [METRIC.LP_FEES]: "Swap fees paid to liquidity providers." },
  },
};

export default adapter;
