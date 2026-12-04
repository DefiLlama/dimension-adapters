import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";

// Pangolin Aggregator Router, verified on Snowscan as "Router":
// https://snowscan.xyz/address/0x757121C9a8259C4d6B6956c283355B2902A6BAA2#code
// Deployed 2025-11-20 in tx 0x1bea5a15ec04379c11d5630819bd66cca9ae873c735eb1bde64f9367532ae909
const ROUTER = "0x757121C9a8259C4d6B6956c283355B2902A6BAA2";

const SWAP_EXACT_IN =
  "event SwapExactIn(address indexed sender,address to,address tokenIn,address tokenOut,uint256 amountIn,uint256 amountOut)";
const SWAP_EXACT_OUT =
  "event SwapExactOut(address indexed sender,address to,address tokenIn,address tokenOut,uint256 amountIn,uint256 amountOut)";

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();

  const swapsIn = await options.getLogs({ target: ROUTER, eventAbi: SWAP_EXACT_IN });
  swapsIn.forEach((log: any) => dailyVolume.add(log.tokenIn, log.amountIn));

  const swapsOut = await options.getLogs({ target: ROUTER, eventAbi: SWAP_EXACT_OUT });
  swapsOut.forEach((log: any) => dailyVolume.add(log.tokenOut, log.amountOut));

  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.AVAX],
  start: "2025-11-20",
  // Swaps are routed to Pangolin V2/V3 pools and to third-party aggregators
  // (KyberSwap, 0x, Velora, Fly), which already count the same flow in their own listings.
  doublecounted: true,
  methodology: {
    Volume:
      "Value of all token swaps executed through the Pangolin Aggregator Router on Avalanche. Each user swap is counted once, using the amount of the token sold for exact-input swaps and the amount of the token bought for exact-output swaps.",
  },
};

export default adapter;
