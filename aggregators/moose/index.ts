import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { addOneToken } from "../../helpers/prices";

// Moose aggregator proxy on Monad: https://monadscan.com/address/0xd1b844a2443704bcb2f737a7434513437438b65e
const MOOSE_AGGREGATOR = '0xd1b844a2443704bcb2f737a7434513437438b65e';

const APP_SWAP_EVENT = 'event SwapExecuted(address indexed account, address indexed owner, bytes32 indexed quoteId, address tokenIn, address tokenOut, uint256 amountIn, uint256 amountOut, uint8 mode)';
const API_SWAP_EVENT = 'event DirectSwapExecuted(address indexed owner, bytes32 indexed quoteId, address tokenIn, address tokenOut, uint256 amountIn, uint256 amountOut, uint256 protocolFee, uint256[] routeInputs, uint256[] routeOutputs, uint256[] poolInputs, uint256[] poolOutputs)';

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();

  const [appSwaps, apiSwaps] = await Promise.all([
    options.getLogs({ target: MOOSE_AGGREGATOR, eventAbi: APP_SWAP_EVENT }),
    options.getLogs({ target: MOOSE_AGGREGATOR, eventAbi: API_SWAP_EVENT }),
  ]);

  for (const log of [...appSwaps, ...apiSwaps]) {
    addOneToken({ balances: dailyVolume, token0: log.tokenIn, amount0: log.amountIn, token1: log.tokenOut, amount1: log.amountOut });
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
    Volume: 'Value of every token swap routed through the Moose aggregator on Monad, from both the Moose app and the Moose API.',
  },
};

export default adapter;
