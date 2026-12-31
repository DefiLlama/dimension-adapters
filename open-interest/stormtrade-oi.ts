import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { proxiedFetch } from "../utils/fetchURL";

const MARKETS_URL = "https://api.storm.tg/api/markets";
const USD_SCALE = 1e9;

const fetch = async (_options: FetchOptions) => {
  // storm.tg's Cloudflare returns 403 to the server IP (2026-11); proxiedFetch routes through
  // PROXY_AUTH and falls back to a direct GET when no proxy is configured
  const markets = await proxiedFetch(MARKETS_URL);

  let longOpenInterestAtEnd = 0;
  let shortOpenInterestAtEnd = 0;
  for (const market of markets) {
    if (market.settings.status !== "active") continue;
    longOpenInterestAtEnd += Number(market.amm.openInterestLong) / USD_SCALE;
    shortOpenInterestAtEnd += Number(market.amm.openInterestShort) / USD_SCALE;
  }

  return {
    // Pool venue: every position is its own contract against the AMM vault (longs and shorts are not
    // matched against each other), so long + short counts each open position exactly once.
    openInterestAtEnd: longOpenInterestAtEnd + shortOpenInterestAtEnd,
    longOpenInterestAtEnd,
    shortOpenInterestAtEnd,
  };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: false, // OI is a snapshot; hourly records would be summed into the daily value
  fetch,
  runAtCurrTime: true,
  chains: [CHAIN.TON],
};

export default adapter;
