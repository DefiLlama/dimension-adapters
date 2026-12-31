import { id } from "ethers";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import ADDRESSES from "../../helpers/coreAssets.json";
import { addOneToken } from "../../helpers/prices";

const POOL_MANAGER = "0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1"; // Uniswap v4 PoolManager on Elysium
const XTRA_HOOK = "0xA38Bd13327A704cf2e48f7B2b27d6a7A20e42080"; // only its owner or manager can create a pool with it
const XTRA_HOOK_DEPLOY_BLOCK = 23429376;

const INITIALIZE_EVENT = "event Initialize(bytes32 indexed id, address indexed currency0, address indexed currency1, uint24 fee, int24 tickSpacing, address hooks, uint160 sqrtPriceX96, int24 tick)";
const SWAP_EVENT = "event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)";
const SWAP_TOPIC = id("Swap(bytes32,address,int128,int128,uint160,uint128,int24,uint24)");

export const wrapNative = (token: string) => (token === ADDRESSES.null ? ADDRESSES.elysium.WHYPE : token);

export async function getHookPoolSwaps(options: FetchOptions) {
  const initialized = await options.getLogs({ target: POOL_MANAGER, eventAbi: INITIALIZE_EVENT, fromBlock: XTRA_HOOK_DEPLOY_BLOCK, cacheInCloud: true });
  const pools = new Map<string, { token0: string; token1: string }>();
  for (const log of initialized)
    if (log.hooks.toLowerCase() === XTRA_HOOK.toLowerCase())
      pools.set(log.id.toLowerCase(), { token0: wrapNative(log.currency0), token1: wrapNative(log.currency1) });
  if (!pools.size) return [];

  const swaps = await options.getLogs({ target: POOL_MANAGER, eventAbi: SWAP_EVENT, topics: [SWAP_TOPIC, [...pools.keys()]] as any });
  return swaps.map((log: any) => ({
    ...pools.get(log.id.toLowerCase())!,
    amount0: BigInt(log.amount0),
    amount1: BigInt(log.amount1),
    feePips: BigInt(log.fee),
  }));
}

async function fetch(options: FetchOptions) {
  const dailyVolume = options.createBalances();
  for (const swap of await getHookPoolSwaps(options)) {
    if (swap.feePips === 0n) continue; // fee-exempt: the xLP vault re-centering the pool it provides liquidity to
    addOneToken({ balances: dailyVolume, token0: swap.token0, amount0: swap.amount0, token1: swap.token1, amount1: swap.amount1 });
  }
  return { dailyVolume };
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ELYSIUM],
  doublecounted: true, // these pools live in the Uniswap v4 PoolManager that dexs/uniswap-v4 tracks
  start: "2026-12-12",
  methodology: {
    Volume: "Value of every swap in Xtrahype's own Uniswap v4 pools (the pools using its XtraHook fee hook), excluding the fee-free swaps its xLP liquidity vault makes to rebalance those pools.",
  },
};

export default adapter;
