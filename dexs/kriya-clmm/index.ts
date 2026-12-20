import { chains } from "@defillama/sdk";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { queryEventsInWindow } from "../../helpers/sui";

// Kriya CLMM pools on Sui; volume is read from the trade::SwapEvent the pools emit.
// The Kriya API (api.kriya.finance) went offline in April 2026, so on-chain events are the data source.
const KRIYA_CLMM_PACKAGE =
  "0xf6c05e2d9301e6e91dc6ab6c3ca918f7d55896e1f1edd64adc0e615cde27ebf1";
const POOL_TYPE = `${KRIYA_CLMM_PACKAGE}::pool::Pool`;
const SWAP_EVENT = `${KRIYA_CLMM_PACKAGE}::trade::SwapEvent`;

const normalizeCoinType = (name: string) =>
  name.startsWith("0x") ? name : `0x${name}`;

async function fetch(options: FetchOptions) {
  const dailyVolume = options.createBalances();

  const pools = await chains.sui.getObjectsByType({ chain: CHAIN.SUI, type: POOL_TYPE });
  const coinsByPool = new Map<string, [string, string]>();
  for (const pool of pools) {
    coinsByPool.set(pool.fields.id.id, [
      normalizeCoinType(pool.fields.type_x.fields.name),
      normalizeCoinType(pool.fields.type_y.fields.name),
    ]);
  }

  const events = await queryEventsInWindow(SWAP_EVENT, options);
  for (const event of events) {
    const coins = coinsByPool.get(event.pool_id);
    if (!coins) throw new Error(`kriya-clmm: pool ${event.pool_id} not found`);
    const [coinX, coinY] = coins;
    // x_for_y true means the trader paid coin X and received coin Y; otherwise paid coin Y.
    // Each swap is booked once, on the coin paid in.
    if (event.x_for_y) dailyVolume.add(coinX, BigInt(event.amount_x));
    else dailyVolume.add(coinY, BigInt(event.amount_y));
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
    Volume:
      "USD value of the coin paid into each swap on Kriya CLMM pools, read from the trade::SwapEvent emitted by the pools. Each swap is counted once, on the paid-in side (x_for_y true: amount_x of coin X, otherwise amount_y of coin Y).",
  },
};

export default adapter;
