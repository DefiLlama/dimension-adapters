import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import ADDRESSES from "../../helpers/coreAssets.json";

// Cloak v2 on Elysium (chainId 99901): private swaps routed by Cloak's router out of one shielded vault and into
// another (Gloam's main vault, Cloak's launch vault, Cloak's ecosystem vault), through up to three Uniswap v4 pools:
// USDC, HYPE, KNTQ, Cloak launch tokens and listed outside tokens. Each swap emits LaunchSwap with what it spent.
const ROUTERS = [
  "0x13de29b8801fcaba9d476c68869a4286cf3203b3", // CloakRouterV4
  "0xa0aed21d694809ade5b001d413c826ca63247818", // CloakLaunchSwapV4
  "0x6d7cae8b84992ac88c60f4e4c416ffdfd4ceb7d7", // CloakRouter, since Dec 12, 2026
  "0xf9e30f01ef3b385464a2267e928c8deab4de2b1d", // CloakRouter, since Dec 23, 2026
];
const LAUNCH_SWAP = "event LaunchSwap(bytes32 indexed id, address indexed assetIn, address indexed assetOut, uint256 amountIn, uint256 amountOut, uint256 leftover)";

// sides that always have a price: native HYPE and USDC. A launch token may have none yet, so a swap is valued by its
// HYPE or USDC side when it has one, and by what it spent otherwise.
const NATIVE = "0x0000000000000000000000000000000000000000";
const PRICED = new Set([NATIVE, ADDRESSES.elysium.USDC.toLowerCase()]);

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const swaps = await options.getLogs({ targets: ROUTERS, eventAbi: LAUNCH_SWAP });
  // amountIn is what the swap actually spent (the leftover is returned to the trader); amountOut is what it bought
  for (const s of swaps) {
    const assetIn = String(s.assetIn).toLowerCase();
    const assetOut = String(s.assetOut).toLowerCase();
    if (!PRICED.has(assetIn) && PRICED.has(assetOut)) dailyVolume.add(assetOut, s.amountOut);
    else dailyVolume.add(assetIn, s.amountIn);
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
    Volume: "The amount spent by every private swap Cloak's router makes between shielded vaults (Gloam's main vault and Cloak's launch and ecosystem vaults), valued by its HYPE or USDC side when it has one (launch tokens may have no price yet), else by what it spent.",
  },
};

export default adapter;
