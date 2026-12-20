import { chains } from "@defillama/sdk";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { addOneToken } from "../../helpers/prices";
import { queryEventsInWindow } from "../../helpers/sui";

const KRIYA_CLMM_PACKAGE = "0xf6c05e2d9301e6e91dc6ab6c3ca918f7d55896e1f1edd64adc0e615cde27ebf1";
const POOL_TYPE = `${KRIYA_CLMM_PACKAGE}::pool::Pool`;
const SWAP_EVENT = `${KRIYA_CLMM_PACKAGE}::trade::SwapEvent`;

async function fetch(options: FetchOptions) {
  const dailyVolume = options.createBalances();

  const pools = await chains.sui.getObjectsByType({ chain: CHAIN.SUI, type: POOL_TYPE });
  const coinsByPool = new Map<string, [string, string]>();
  for (const pool of pools) {
    coinsByPool.set(pool.fields.id.id, [
      chains.sui.normalizeCoinType(pool.fields.type_x.fields.name),
      chains.sui.normalizeCoinType(pool.fields.type_y.fields.name),
    ]);
  }

  const events = await queryEventsInWindow(SWAP_EVENT, options);
  for (const event of events) {
    const coins = coinsByPool.get(event.pool_id);
    if (!coins) throw new Error(`kriya-clmm: pool ${event.pool_id} not found`);
    addOneToken({ balances: dailyVolume, token0: coins[0], amount0: event.amount_x, token1: coins[1], amount1: event.amount_y });
  }

  return { dailyVolume };
}

const adapter: SimpleAdapter = {
  version: 2,
  fetch,
  chains: [CHAIN.SUI],
  start: "2024-07-16",
  deadFrom: "2026-08-13", // last swap on the CLMM pools was 2026-08-12
  pullHourly: true,
  isExpensiveAdapter: true,
  methodology: {
    Volume: "Value of every swap on Kriya CLMM pools, read from the trade::SwapEvent the pools emit. Each swap is counted once, on the core-asset side of the pair.",
  },
};

export default adapter;
