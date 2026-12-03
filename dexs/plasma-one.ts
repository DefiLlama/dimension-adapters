import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";
import { addTokensReceived } from "../helpers/token";

const USDT0 = ADDRESSES.plasma.USDT0;
const CARD_SPEND_POOL = "0xc7eda2b178c8488aa98dd1a3711566634d725268";
const CARD_SETTLEMENT = "0x4e8341b2c4adda17d6d27865d444b4f0f419af30";
const CARD_TARGETS = [CARD_SPEND_POOL, CARD_SETTLEMENT];

const fetch = async (options: FetchOptions) => {
  const dailyVolume = await addTokensReceived({
    options,
    token: USDT0,
    targets: CARD_TARGETS,
    logFilter: (log) => log.from !== ADDRESSES.null && !CARD_TARGETS.includes(log.from),
  });

  return { dailyVolume };
};

const methodology = {
  Volume: "USDT0 spent with Plasma One cards: inflows to the card spend pool and its settlement address, excluding sweeps between the two.",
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
