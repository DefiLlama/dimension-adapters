import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";

// Cloak v2 on Elysium (chainId 99901): trading volume in Cloak launch pools, the Uniswap v4 pools every Cloak launch
// opens on CloakV4Hook. Every pool pairs native HYPE (currency0) with the launch token, so volume is the HYPE side of
// each swap. Private trades (router and batch rounds) swap through these same pools, so they are included once.
const HOOK = "0x0df8E5771Cad0DEb29b7544b3bDe5A993D342a80";
const HOOK_BLOCK = 6033579;
const POOL_MANAGER = "0xe2e105d3f7209a9da11f83ccf3e7398a753823f1";
const SWAP_TOPIC = "0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f";
const NATIVE = "0x0000000000000000000000000000000000000000";

const LISTED = "event Listed(address indexed token, bytes32 indexed id, address market, address feeTo, uint160 sqrtPriceX96, uint128 liquidity, uint256 hype, uint256 tokens)";
const SWAP = "event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)";

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const toBlock = await options.getToBlock();
  const listed = await options.getLogs({ target: HOOK, eventAbi: LISTED, fromBlock: HOOK_BLOCK, toBlock, cacheInCloud: true });
  const pools = [...new Set(listed.map((l: any) => String(l.id).toLowerCase()))];
  // pool by pool: Elysium's PoolManager is too busy to read whole
  for (const id of pools) {
    const swaps = await options.getLogs({ target: POOL_MANAGER, eventAbi: SWAP, topics: [SWAP_TOPIC, id] });
    for (const s of swaps) {
      const hype = BigInt(s.amount0);
      dailyVolume.add(NATIVE, hype < 0n ? -hype : hype, "Launch pool swaps");
    }
  }
  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  // logs only, so hourly windows work
  pullHourly: true,
  fetch,
  chains: [CHAIN.ELYSIUM],
  start: "2026-11-13", // Cloak v2's mainnet deploy (the factory's first block, 6033579)
  methodology: {
    Volume: "The HYPE side of every swap in a Cloak launch pool (Uniswap v4 pools on CloakV4Hook), public and private trades alike.",
  },
  breakdownMethodology: {
    Volume: {
      "Launch pool swaps": "The HYPE side of each swap in a Cloak launch pool, read from the PoolManager's Swap events pool by pool.",
    },
  },
};

export default adapter;
