import { EventFragment } from "ethers";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { getConfig } from "../../helpers/cache";
import { CHAIN } from "../../helpers/chains";
import ADDRESSES from "../../helpers/coreAssets.json";
import { addOneToken } from "../../helpers/prices";

// every Naos router per chain, current and past, with the topic0 of the swap event it emits
const ROUTERS_API = "https://api.naos.trade/api/v1/routers";

const swapEvents = [
  "event Based(address indexed trader, address indexed input, address indexed output, uint256 spent, uint256 received, uint256 fee)",
  "event Naos(address indexed trader, address indexed input, address indexed output, uint256 spent, uint256 received, uint256 feeAmount, address integrator, uint256 integratorAmount, address referrer, uint256 referrerAmount, address cashback, uint256 cashbackAmount)",
  "event Naos(address indexed trader, address indexed input, address indexed output, uint256 spent, uint256 received, uint256 feeAmount, address integrator, uint256 integratorAmount, address referrer, uint256 referrerAmount, address cashback, uint256 cashbackAmount, address sponsor, uint256 sponsoredAmount)",
];
const swapEventByTopic0: Record<string, string> = Object.fromEntries(swapEvents.map((abi) => [EventFragment.from(abi).topicHash, abi]));

type Router = { address: string; event: string };

const chainConfig: Record<string, { apiKey: string; start: string }> = {
  [CHAIN.ETHEREUM]: { apiKey: "eth", start: "2025-11-02" },
  [CHAIN.PLASMA]: { apiKey: "plasma", start: "2025-11-02" },
  [CHAIN.INK]: { apiKey: "ink", start: "2025-11-03" },
  [CHAIN.XLAYER]: { apiKey: "xlayer", start: "2025-11-03" },
  [CHAIN.HYPERLIQUID]: { apiKey: "hype", start: "2025-11-04" },
  [CHAIN.BASE]: { apiKey: "base", start: "2025-11-06" },
  [CHAIN.ABSTRACT]: { apiKey: "abs", start: "2025-11-12" },
  [CHAIN.MONAD]: { apiKey: "monad", start: "2025-11-24" },
  [CHAIN.AVAX]: { apiKey: "avax", start: "2025-12-14" },
  [CHAIN.BSC]: { apiKey: "bsc", start: "2025-12-18" },
  [CHAIN.STORY]: { apiKey: "story", start: "2026-01-17" },
  [CHAIN.ARBITRUM]: { apiKey: "arb", start: "2026-01-22" },
  [CHAIN.UNICHAIN]: { apiKey: "uni", start: "2026-01-26" },
  [CHAIN.MEGAETH]: { apiKey: "megaeth", start: "2026-02-08" },
  [CHAIN.TEMPO]: { apiKey: "tempo", start: "2026-03-21" },
  [CHAIN.ROBINHOOD]: { apiKey: "robinhood", start: "2026-06-21" },
  [CHAIN.ARC]: { apiKey: "arc", start: "2026-07-17" },
  [CHAIN.STABLE]: { apiKey: "stable", start: "2026-07-22" },
  [CHAIN.ELYSIUM]: { apiKey: "elysium", start: "2026-10-29" },
};

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const routersByChain: Record<string, Router[]> = await getConfig("naos-trade", ROUTERS_API);
  const routers = routersByChain?.[chainConfig[options.chain].apiKey];
  if (!Array.isArray(routers)) throw new Error(`naos-trade: no router list for ${options.chain}`);

  const targetsByTopic0: Record<string, string[]> = {};
  for (const { address, event } of routers) {
    if (!swapEventByTopic0[event]) throw new Error(`naos-trade: unknown swap event ${event} on router ${address}`);
    (targetsByTopic0[event] ??= []).push(address);
  }

  // one scan per event over the window, kept to the Naos routers: a getLogs with targets is one request per
  // router per block chunk, and a chain has up to 51 routers
  for (const [topic0, targets] of Object.entries(targetsByTopic0)) {
    const routerSet = new Set(targets.map((address) => address.toLowerCase()));
    const logs = await options.getLogs({ eventAbi: swapEventByTopic0[topic0], noTarget: true, entireLog: true, parseLog: true });
    for (const { address, args: log } of logs) {
      if (!routerSet.has(String(address).toLowerCase())) continue;
      if (log.input.toLowerCase() === ADDRESSES.null) dailyVolume.add(ADDRESSES.null, log.spent);
      else addOneToken({ balances: dailyVolume, token0: log.input, amount0: log.spent, token1: log.output, amount1: log.received });
    }
  }

  return { dailyVolume };
};

const methodology = {
  Volume: "Value of all swaps executed through the Naos router contracts, from the Naos web app, the Naos API, trading bots and third-party apps that integrate the router.",
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  methodology,
};

export default adapter;
