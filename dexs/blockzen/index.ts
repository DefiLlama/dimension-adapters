import { SimpleAdapter, FetchOptions } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { addOneToken } from "../../helpers/prices";

// Blockzen's address: https://github.com/lambdaclass/propamm-router-contracts/pull/129
const blockzen = "0xC96F780a5d0E16AeD2F83b5A7fd043C5Edf07Ce0";
const swappedEvent = 'event Swapped(address indexed sender, address indexed tokenIn, address indexed tokenOut, uint256 amountIn, uint256 amountOut, address recipient)';

async function fetch(options: FetchOptions) {
  const { getLogs, createBalances } = options;
  const dailyVolume = createBalances();
  const logs = await getLogs({ target: blockzen, eventAbi: swappedEvent });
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
  Volume: "Total value traded against Blockzen, counted once per swap. Blockzen is a market maker that fills orders out of its own token inventory instead of shared liquidity pools, so this counts only the trades it fills itself.",
}

const adapter: SimpleAdapter = {
  version: 2,
  fetch,
  pullHourly: true,
  chains: [CHAIN.ETHEREUM],
  start: "2026-12-10",
  methodology,
};

export default adapter;
