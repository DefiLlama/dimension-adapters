import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { getConfig } from "../../helpers/cache";
import { CHAIN } from "../../helpers/chains";
import ADDRESSES from "../../helpers/coreAssets.json";
import { addOneToken } from "../../helpers/prices";

// Naos (https://naos.trade) executes swaps through its own router contracts: the Naos web app, the Naos API,
// trading bots and third-party apps that integrate the router all trade through them. Every swap emits one
// event from the router with the trader, the input and output tokens and the amounts actually spent and
// received (native coin = zero address).
//
// The router list comes from the Naos API: every router that has served trades on each chain, current and past,
// with the topic0 of the swap event it emits. It updates on its own when a new router is deployed.
const ROUTERS_API = "https://api.naos.trade/api/v1/routers";

// swap event by topic0 (three generations, each router emits exactly one of them)
const EVENTS: Record<string, string> = {
  "0xfcf3c72b46cd8289bee1e14d68ae9844aacdc534717116dc68921011c29433d5":
    "event Based(address indexed trader, address indexed input, address indexed output, uint256 spent, uint256 received, uint256 fee)",
  "0x20eae493cb6f62bac3412480a022ed83f63fb5cf06388673097de63380a71163":
    "event Naos(address indexed trader, address indexed input, address indexed output, uint256 spent, uint256 received, uint256 feeAmount, address integrator, uint256 integratorAmount, address referrer, uint256 referrerAmount, address cashback, uint256 cashbackAmount)",
  "0x2ed5a8749a7e3a68a074750cc77850912a0708dc62ab7ea42b0c3e5beb36f017":
    "event Naos(address indexed trader, address indexed input, address indexed output, uint256 spent, uint256 received, uint256 feeAmount, address integrator, uint256 integratorAmount, address referrer, uint256 referrerAmount, address cashback, uint256 cashbackAmount, address sponsor, uint256 sponsoredAmount)",
};

type Router = { address: string; event: string; since: string };

// `key` is the chain's key in the Naos API response, `start` the day of the first swap on the chain
const chainConfig: Record<string, { key: string; start: string }> = {
  [CHAIN.ETHEREUM]: { key: "eth", start: "2025-11-02" },
  [CHAIN.PLASMA]: { key: "plasma", start: "2025-11-02" },
  [CHAIN.INK]: { key: "ink", start: "2025-11-03" },
  [CHAIN.XLAYER]: { key: "xlayer", start: "2025-11-03" },
  [CHAIN.HYPERLIQUID]: { key: "hype", start: "2025-11-04" },
  [CHAIN.BASE]: { key: "base", start: "2025-11-06" },
  [CHAIN.ABSTRACT]: { key: "abs", start: "2025-11-12" },
  [CHAIN.MONAD]: { key: "monad", start: "2025-11-24" },
  [CHAIN.AVAX]: { key: "avax", start: "2025-12-14" },
  [CHAIN.BSC]: { key: "bsc", start: "2025-12-18" },
  [CHAIN.STORY]: { key: "story", start: "2026-01-17" },
  [CHAIN.ARBITRUM]: { key: "arb", start: "2026-01-22" },
  [CHAIN.UNICHAIN]: { key: "uni", start: "2026-01-26" },
  [CHAIN.MEGAETH]: { key: "megaeth", start: "2026-02-08" },
  [CHAIN.TEMPO]: { key: "tempo", start: "2026-03-21" },
  [CHAIN.ROBINHOOD]: { key: "robinhood", start: "2026-06-21" },
  [CHAIN.ARC]: { key: "arc", start: "2026-07-17" },
  [CHAIN.STABLE]: { key: "stable", start: "2026-07-22" },
  [CHAIN.ELYSIUM]: { key: "elysium", start: "2026-10-29" },
};

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  // fetched once per run and cached
  const routers: Record<string, Router[]> = await getConfig("naos-trade", ROUTERS_API);

  // every configured chain is in the API response: a missing key means the list could not be loaded
  // (API down and no cached copy), so fail the run instead of reporting zero volume
  const chainRouters = routers?.[chainConfig[options.chain].key];
  if (!Array.isArray(chainRouters)) throw new Error(`naos-trade: no router list for ${options.chain} from ${ROUTERS_API}`);

  const targetsByEvent: Record<string, string[]> = {};
  for (const { address, event } of chainRouters) {
    if (!EVENTS[event]) continue;
    (targetsByEvent[event] ??= []).push(address);
  }

  for (const [event, targets] of Object.entries(targetsByEvent)) {
    const logs = await options.getLogs({ targets, eventAbi: EVENTS[event] });
    for (const log of logs) {
      // the router reports the native coin as the zero address, which is not in the core asset lists:
      // value a native-input swap by the native amount spent, like any other major input asset
      if (log.input.toLowerCase() === ADDRESSES.null) dailyVolume.add(ADDRESSES.null, log.spent);
      else addOneToken({ balances: dailyVolume, token0: log.input, amount0: log.spent, token1: log.output, amount1: log.received });
    }
  }

  return { dailyVolume };
};

const methodology = {
  Volume: "Volume is the amount of every swap executed through the Naos router contracts (Naos web app, Naos API, trading bots and third-party apps that integrate the router), read from the swap event each router emits. The router list is read from the Naos API. A swap is valued by its input when the input is a major asset or the native coin, otherwise by its output.",
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  methodology,
};

export default adapter;
