import { SimpleAdapter, FetchOptions } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { addOneToken } from "../../helpers/prices";

// Wilbrr moved to a new contract: https://github.com/lambdaclass/propamm-router-contracts/pull/129
const wilbrrContracts = [
  "0x6E27bB694393840e253262361B79187d4899e9CF", // swaps from 2026-10-20 to 2026-11-24
  "0x5f4Ae506d1Ae7531544D7F6c6548aD598176C685", // swaps since 2026-12-01
];
const swappedEvent = 'event Swapped(address indexed sender, address indexed tokenIn, address indexed tokenOut, uint256 amountIn, uint256 amountOut, address recipient)';

async function fetch(options: FetchOptions) {
  const { getLogs, createBalances } = options;
  const dailyVolume = createBalances();
  const logs = await getLogs({ targets: wilbrrContracts, eventAbi: swappedEvent });
  logs.forEach((log: any) => {
    addOneToken({
      chain: options.chain,
      balances: dailyVolume,
      token0: log.tokenIn,
      amount0: log.amountIn,
      token1: log.tokenOut,
      amount1: log.amountOut
    })
  });
  return { dailyVolume };
}

const methodology = {
  Volume: "Total value traded against Wilbrr, counted once per swap. Wilbrr is a market maker that fills orders out of its own token inventory instead of shared liquidity pools, so this counts only the trades it fills itself.",
}

const adapter: SimpleAdapter = {
  version: 2,
  fetch,
  pullHourly: true,
  chains: [CHAIN.ETHEREUM],
  start: "2026-10-20",
  methodology,
};

export default adapter;
