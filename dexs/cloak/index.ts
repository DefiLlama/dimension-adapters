import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";

// Cloak v2 on Elysium (chainId 99901): trading volume in Cloak launch pools, the Uniswap v4 pools every Cloak launch
// opens on CloakV4Hook. Every pool pairs native HYPE (currency0) with the launch token, so volume is the HYPE side of
// each swap. Private trades (router and batch rounds) swap through these same pools, so they are included once.
// The pools sit in the shared Uniswap v4 PoolManager, which dexs/uniswap-v4 also tracks: hence doublecounted.
const HOOKS = [
  "0x0df8E5771Cad0DEb29b7544b3bDe5A993D342a80", // launches before Dec 12, 2026
  "0xef1a6351886fc97635442afa271f574c51f72a80", // since Dec 12, 2026
  "0x7E763b81C51fdA6F68FF0AF18151404a451EAA80", // since Dec 23, 2026
];
const HOOK_BLOCK = 6033579;
const POOL_MANAGER = "0xe2e105d3f7209a9da11f83ccf3e7398a753823f1"; // Uniswap v4 PoolManager on Elysium; Cloak's addresses: https://github.com/cloakonelysium-beep/Cloak/blob/main/docs/MAINNET-CONTRACTS.md
const SWAP_TOPIC = "0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f";
const NATIVE = "0x0000000000000000000000000000000000000000";
const POOLS_PER_CALL = 100;
const FEE_UNITS = 1_000_000n; // v4 fees are in pips (Uniswap v4-core, LPFeeLibrary.MAX_LP_FEE)

const LISTED = "event Listed(address indexed token, bytes32 indexed id, address market, address feeTo, uint160 sqrtPriceX96, uint128 liquidity, uint256 hype, uint256 tokens)";
const SWAP = "event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)";

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const toBlock = await options.getToBlock();
  const listed = await options.getLogs({ targets: HOOKS, eventAbi: LISTED, fromBlock: HOOK_BLOCK, toBlock, cacheInCloud: true });
  const pools = [...new Set(listed.map((l: any) => String(l.id).toLowerCase()))];
  // PoolManager swaps of the Cloak pool ids only (topic1), a batch of ids per call
  for (let i = 0; i < pools.length; i += POOLS_PER_CALL) {
    const swaps = await options.getLogs({ target: POOL_MANAGER, eventAbi: SWAP, topics: [SWAP_TOPIC, pools.slice(i, i + POOLS_PER_CALL)] as any });
    for (const s of swaps) {
      const hype = BigInt(s.amount0);
      const fee = BigInt(s.fee);
      // negative = HYPE paid in, fee included. Positive = HYPE received after the fee (taken from the launch token paid
      // in), so the fee is added back to get the gross amount. Fee is in pips (1_000_000 = 100%), never above 50%.
      dailyVolume.add(NATIVE, hype < 0n ? -hype : (hype * FEE_UNITS) / (FEE_UNITS - fee));
    }
  }
  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  // logs only, so hourly windows work
  pullHourly: true,
  doublecounted: true, // these swaps are already counted by the uniswap-v4 adapter (same PoolManager)
  fetch,
  chains: [CHAIN.ELYSIUM],
  start: "2026-11-13", // Cloak v2's mainnet deploy (the factory's first block, 6033579)
  methodology: {
    Volume: "The HYPE side of every swap in a Cloak launch pool (Uniswap v4 pools on CloakV4Hook), before the trading fee, public and private trades alike.",
  },
};

export default adapter;
