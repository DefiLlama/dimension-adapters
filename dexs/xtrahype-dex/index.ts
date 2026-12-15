// Xtrahype DEX: trading volume in Xtrahype's own Uniswap v4 pools on Elysium, the pools that use the XtraHook
// (dynamic fee hook 0xA38Bd13327A704cf2e48f7B2b27d6a7A20e42080). Swaps routed elsewhere by the Xtrahype router
// are counted in aggregators/xtrahype, not here. Fees for both are in fees/xtrahype.
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";

export const POOL_MANAGER = "0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1"; // Uniswap v4 PoolManager on Elysium
export const WHYPE = "0xbA876237B0F021A6c6D852d6c26E107997cC5E81"; // WHYPE on Elysium: native HYPE (currency 0x0) is counted as WHYPE for pricing

// XtraHook pools: id = keccak256(abi.encode(PoolKey)). Add a line when a new hook pool is created.
export const HOOK_POOLS: { id: string; currency0: string; currency1: string }[] = [
  {
    // USDC / WHYPE, dynamic fee, tick spacing 10
    id: "0x079a6a5ec2aa0afd371fd5a4eaf55b7153d85c249be6f15087a804193087e1a1",
    currency0: "0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65",
    currency1: "0xbA876237B0F021A6c6D852d6c26E107997cC5E81",
  },
];

export const SWAP_EVENT =
  "event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)";

const native = (t: string) => (t === "0x0000000000000000000000000000000000000000" ? WHYPE : t);

// Every swap in the hook pools in the window: the token paid in, the amount paid in, and the fee in pips.
// In v4 the Swap event's amounts are the swapper's deltas: the negative one is what the swapper paid in.
export async function hookPoolSwaps(options: FetchOptions) {
  const swaps: { token: string; amountIn: bigint; feePips: bigint }[] = [];
  for (const pool of HOOK_POOLS) {
    const logs = await options.getLogs({
      target: POOL_MANAGER,
      eventAbi: SWAP_EVENT,
      // topic0 = keccak256("Swap(bytes32,address,int128,int128,uint160,uint128,int24,uint24)"), the SWAP_EVENT above;
      // topic1 = the pool id, so only this pool's swaps come back from the PoolManager
      topics: ["0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f", pool.id],
    });
    for (const log of logs) {
      const a0 = BigInt(log.amount0);
      const a1 = BigInt(log.amount1);
      const [token, amountIn] = a0 < 0n ? [pool.currency0, -a0] : [pool.currency1, -a1];
      if (amountIn <= 0n) continue;
      swaps.push({ token: native(token), amountIn, feePips: BigInt(log.fee) });
    }
  }
  return swaps;
}

async function fetch(options: FetchOptions) {
  const dailyVolume = options.createBalances();
  for (const s of await hookPoolSwaps(options)) dailyVolume.add(s.token, s.amountIn);
  return { dailyVolume };
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ELYSIUM],
  // these swaps are also in Elysium's Uniswap v4 PoolManager, which dexs/uniswap-v4 tracks
  doublecounted: true,
  start: "2026-12-12", // XtraHook created 2026-12-12 (block 23429376)
  methodology: {
    Volume: "Sum of the input amount of every swap in Xtrahype's own Uniswap v4 hook pools (pools whose hook is XtraHook), from the PoolManager's Swap events.",
  },
};

export default adapter;
