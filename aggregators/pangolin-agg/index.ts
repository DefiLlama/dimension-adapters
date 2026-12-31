import ADDRESSES from "../../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { addOneToken } from "../../helpers/prices";

// Pangolin Aggregator Router: https://snowscan.xyz/address/0x757121C9a8259C4d6B6956c283355B2902A6BAA2#code
const ROUTER = "0x757121C9a8259C4d6B6956c283355B2902A6BAA2";

// Its only trusted logic (ForwarderLogic 0xca3fc8E01FFb90A7fB35dEeBF5B77d6Fe8cB3642) reverts exact-output swaps, so SwapExactOut never fires.
const SWAP_EXACT_IN =
  "event SwapExactIn(address indexed sender,address to,address tokenIn,address tokenOut,uint256 amountIn,uint256 amountOut)";

// Senders above this many swaps a day are wash bots looping one pair back and forth; organic senders peak at 84.
const MAX_DAILY_SWAPS_PER_SENDER = 100;

const toWrapped = (token: string) => (token === ADDRESSES.null ? ADDRESSES.avax.WAVAX : token);

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const swaps = await options.getLogs({ target: ROUTER, eventAbi: SWAP_EXACT_IN });

  const swapsBySender: Record<string, number> = {};
  swaps.forEach((swap: any) => (swapsBySender[swap.sender] = (swapsBySender[swap.sender] ?? 0) + 1));

  swaps
    .filter((swap: any) => swapsBySender[swap.sender] <= MAX_DAILY_SWAPS_PER_SENDER)
    .forEach((swap: any) =>
      addOneToken({
        balances: dailyVolume,
        chain: options.chain,
        token0: toWrapped(swap.tokenIn),
        amount0: swap.amountIn,
        token1: toWrapped(swap.tokenOut),
        amount1: swap.amountOut,
      })
    );

  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  // The wash filter counts each sender's swaps over the whole day.
  pullHourly: false,
  fetch,
  chains: [CHAIN.AVAX],
  start: "2025-11-20",
  // ~99% of non-wash volume is forwarded to KyberSwap, Velora, Odos, Fly or 0x, which count it in their own listings.
  doublecounted: true,
  methodology: {
    Volume:
      "Value of token swaps made through the Pangolin Aggregator on Avalanche, which forwards each swap to Pangolin V2/V3 or to a third-party aggregator (KyberSwap, Odos, Velora, Fly, 0x). Excludes wash trading by bot wallets that swap the same pair back and forth all day.",
  },
};

export default adapter;
