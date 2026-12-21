import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import fetchURL from "../../utils/fetchURL";

// Scallop Perp's public indexer API (TradingView UDF). Bar prices come from Pyth; bar volume `v` is
// Scallop's own fill volume in USD (sum of filled_size * filled_price over every order fill).
// On-chain source, kept here so the adapter can be rebuilt if the API disappears:
// package 0xdd2794f696b4ee8616b8787c1ed2ef1d42c0efde912dc30cbae8a90fa25fc50a, event position::OrderFilledEvent
// (notional = filled_size * filled_price / 10^size_decimal, price with 9 decimals).
const BASE_URL = "https://perp.apis.scallop.io";

// First UTC day Scallop Perp volume is tracked from.
const START_DATE = "2026-12-18";

type PerpSymbol = { symbol: string; baseToken: string; marketIndexes?: number[] };
type UdfBars = { s: string; t?: number[]; v?: number[]; errmsg?: string };

const fetch = async (options: FetchOptions) => {
  const { startTimestamp, endTimestamp } = options;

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
      // Hourly bars; `to` is inclusive of bar start times and must be > `from`.
      const bars: UdfBars = await fetchURL(
        `${BASE_URL}/ohlcv?symbol=${encodeURIComponent(symbol)}&resolution=60&from=${startTimestamp}&to=${endTimestamp - 1}`
      );
      // "no_data": no Pyth bar in the window (e.g. a stock market outside trading hours), so no fills to count.
      if (bars.s === "no_data") return 0;
      if (bars.s !== "ok" || !bars.t || !bars.v) {
        throw new Error(`scallop-perp: unexpected /ohlcv response for ${symbol}: ${bars.s} ${bars.errmsg ?? ""}`);
      }
      // Sum only bars that start inside the half-open window [startTimestamp, endTimestamp).
      let total = 0;
      bars.t.forEach((t, i) => {
        if (t >= startTimestamp && t < endTimestamp) total += Number(bars.v![i]);
      });
      return total;
    })
  );

  const dailyVolume = options.createBalances();
  dailyVolume.addUSDValue(volumes.reduce((sum, v) => sum + v, 0));
  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.SUI],
  start: START_DATE,
  methodology: {
    Volume:
      "Sum of the USD notional (filled size × fill price) of every Scallop Perp order fill in the period, read from Scallop's indexer.",
  },
};

export default adapter;
