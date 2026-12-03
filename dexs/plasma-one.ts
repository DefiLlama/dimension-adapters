import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";

const USDT0 = ADDRESSES.plasma.USDT0;
// Card spends went to this pool, which forwarded them to the settlement address below.
// From 2026-11-29 14:15 UTC spends are sent to the settlement address directly.
const CARD_SPEND_POOL = "0xc7eda2b178c8488aa98dd1a3711566634d725268";
const CARD_SETTLEMENT = "0x4e8341b2c4adda17d6d27865d444b4f0f419af30";
const CARD_TARGETS = [CARD_SPEND_POOL, CARD_SETTLEMENT];
const TRANSFER_EVENT = "event Transfer(address indexed from, address indexed to, uint256 value)";
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

const topic = (address: string) =>
  "0x000000000000000000000000" + address.slice(2).toLowerCase();

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  for (const target of CARD_TARGETS) {
    const spendLogs = await options.getLogs({
      target: USDT0,
      eventAbi: TRANSFER_EVENT,
      topics: [TRANSFER_TOPIC, null, topic(target)],
    });

    for (const log of spendLogs) {
      if (log.from === ADDRESSES.null) continue;
      // pool to settlement sweeps were already counted when they hit the pool
      if (CARD_TARGETS.includes(log.from.toLowerCase())) continue;
      dailyVolume.add(USDT0, log.value);
    }
  }

  return { dailyVolume };
};

const methodology = {
  Volume: "USD inflows to the Plasma One card spend pool and its settlement address, excluding transfers between the two.",
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.PLASMA],
  start: "2026-01-06",
  methodology,
};

export default adapter;
