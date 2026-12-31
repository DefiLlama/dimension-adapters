import { SimpleAdapter, FetchOptions } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { addOneToken } from "../../helpers/prices";

// El Zorro moved to a new contract: https://github.com/lambdaclass/propamm-router-contracts/pull/129
const elZorroContracts = [
  "0xCF211B4dD0D2be5C173Ea57Bcf938FC61d1d3bd3", // swaps from 2026-08-14 to 2026-12-02
  "0x79D282a9e14a9ed1F30F458f9529822448d09B01", // swaps since 2026-12-02
];
const swappedEvent = 'event Swapped(address indexed sender, address indexed tokenIn, address indexed tokenOut, uint256 amountIn, uint256 amountOut, address recipient)';

async function fetch(options: FetchOptions) {
  const { getLogs, createBalances } = options;
  const dailyVolume = createBalances();
  const logs = await getLogs({ targets: elZorroContracts, eventAbi: swappedEvent });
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
  Volume: "Total value traded against El Zorro, counted once per swap. El Zorro is a market maker that fills orders out of its own token inventory instead of shared liquidity pools, so this counts only the trades it fills itself.",
}

const adapter: SimpleAdapter = {
  version: 2,
  fetch,
  pullHourly: true,
  chains: [CHAIN.ETHEREUM],
  start: "2026-08-14",
  methodology,
};

export default adapter;
