import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import fetchURL from "../../utils/fetchURL";

// Scallop Perp's public indexer API (TradingView UDF). Bar prices come from Pyth; bar volume `v` is
// Scallop's own fill volume in USD (sum of filled_size * filled_price over every order fill).
// On-chain source, kept here so the adapter can be rebuilt if the API disappears:
// package 0xdd2794f696b4ee8616b8787c1ed2ef1d42c0efde912dc30cbae8a90fa25fc50a, event position::OrderFilledEvent
// (notional = filled_size * filled_price / 10^size_decimal, price with 9 decimals).
const BASE_URL = "https://perp.apis.scallop.io";

type PerpSymbol = { symbol: string; baseToken: string; marketIndexes?: number[] };

const fetch = async (options: FetchOptions) => {
  const day = options.startOfDay;

  // fetchURL throws on any non-2xx response (e.g. 502 Pyth unavailable, 503 symbols loading),
  // so a temporary API failure fails the run instead of storing a false zero.
  const { symbols, ready } = await fetchURL(`${BASE_URL}/ohlcv/symbols`);
  if (!ready) throw new Error("scallop-perp: /ohlcv/symbols is still loading, result would be incomplete");

  // Only symbols listed on a market trade; the rest are extra chart symbols with no volume.
  // A base token can appear in several symbols, so keep one symbol per base token.
  const markets = new Map<string, string>();
  for (const { symbol, baseToken, marketIndexes } of symbols as PerpSymbol[]) {
    if (marketIndexes?.length && !markets.has(baseToken)) markets.set(baseToken, symbol);
  }

  const volumes = await Promise.all(
    [...markets.values()].map(async (symbol) => {
      // `to` is inclusive of bar start times and must be > `from`; day + 86399 returns only this day's bar.
      const bars = await fetchURL(
        `${BASE_URL}/ohlcv?symbol=${encodeURIComponent(symbol)}&resolution=D&from=${day}&to=${day + 86399}`
      );
      // "no_data": no Pyth bar for this day (e.g. a market listed later), so no fills to count.
      if (bars.s !== "ok") return 0;
      const i = bars.t.indexOf(day);
      return i === -1 ? 0 : Number(bars.v[i]);
    })
  );

  const dailyVolume = options.createBalances();
  dailyVolume.addUSDValue(volumes.reduce((sum, v) => sum + v, 0));
  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  // The API serves fixed UTC daily bars, so this runs once per day.
  version: 1,
  fetch,
  chains: [CHAIN.SUI],
  start: "2026-12-12", // first UTC day with non-zero fill volume (Crypto.SUI/USD)
  methodology: {
    Volume:
      "Sum of the USD notional (filled size × fill price) of every Scallop Perp order fill in the day, read from Scallop's indexer.",
  },
};

export default adapter;
