import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";

// Moose aggregator proxy on Monad: https://monadscan.com/address/0xd1b844a2443704bcb2f737a7434513437438b65e
const MOOSE_AGGREGATOR = '0xd1b844a2443704bcb2f737a7434513437438b65e';

// Swaps from the Moose app (smart accounts, through the ERC-4337 EntryPoint). Signature unchanged since 4 Sep 2026.
const SWAP_EXECUTED = 'event SwapExecuted(address indexed account, address indexed owner, bytes32 indexed quoteId, address tokenIn, address tokenOut, uint256 amountIn, uint256 amountOut, uint8 mode)';
// Swaps from the public Moose API (signed quote, one transaction). Added 30 Oct 2026.
const DIRECT_SWAP_EXECUTED = 'event DirectSwapExecuted(address indexed owner, bytes32 indexed quoteId, address tokenIn, address tokenOut, uint256 amountIn, uint256 amountOut, uint256 protocolFee, uint256[] routeInputs, uint256[] routeOutputs, uint256[] poolInputs, uint256[] poolOutputs)';

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();

  const appSwaps = await options.getLogs({ target: MOOSE_AGGREGATOR, eventAbi: SWAP_EXECUTED });
  const apiSwaps = await options.getLogs({ target: MOOSE_AGGREGATOR, eventAbi: DIRECT_SWAP_EXECUTED });

  // Each swap emits exactly one of the two events, so input amounts are counted once.
  for (const log of [...appSwaps, ...apiSwaps]) {
    dailyVolume.add(log.tokenIn, log.amountIn);
  }

  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.MONAD],
  start: '2026-09-15', // first Moose swaps (moose.trade launch)
  methodology: {
    Volume: 'Sum of the input amount of every swap routed through the Moose aggregator contract on Monad, from SwapExecuted (Moose app) and DirectSwapExecuted (Moose API) events.',
  },
};

export default adapter;
