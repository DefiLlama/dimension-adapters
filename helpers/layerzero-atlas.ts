import { FetchOptions } from "../adapters/types";
import { httpPost } from "../utils/fetchURL";
import { sleep } from "../utils/utils";

// Public JSON-RPC APIs, no key: market data at /market/rpc (https://docs.atlas.layerzero.network/api/market-data),
// account and builder reads at /account/rpc (https://docs.atlas.layerzero.network/api/account)
const API = "https://api.atlas.layerzero.network";

// Reads are limited per IP (https://docs.atlas.layerzero.network/api/rate-limits): a 429 carries the wait in
// error.data.retryAfterMs, and the edge in front of it drops the connection during bursts such as a refill.
// Pace every call and retry a failed one after the wait.
const PACE_MS = 250;

/** One JSON-RPC read against an ATLAS API (`market` or `account`). Throws on a JSON-RPC error, with its `code` on the error. */
export const atlasRpc = async (method: string, params: any = {}, api: "market" | "account" = "market"): Promise<any> => {
  for (let attempt = 0; ; attempt++) {
    await sleep(PACE_MS);
    let response: any;
    try {
      response = await httpPost(`${API}/${api}/rpc`, { jsonrpc: "2.0", id: 1, method, params });
    } catch (e: any) {
      if (attempt >= 5) throw e;
      await sleep(e.axiosError?.data?.retryAfterMs ?? 5000);
      continue;
    }
    if (response.error) {
      const error: any = new Error(`${method}: ${JSON.stringify(response.error)}`);
      error.code = response.error.code;
      throw error;
    }
    return response.result;
  }
};

// Market ids are sequential per kind: spot from 1 (ZROUSDT), perps from 2^32 + 1 (BTCUSDT-PERP).
const FIRST_MARKET_ID = { spot: 1, perp: 2 ** 32 + 1 };
const UNKNOWN_MARKET = -20008; // "Symbol not found"

/**
 * Runs `read` for every market id of a kind (`perp` or `spot`) and returns the results.
 *
 * A market closed to new orders leaves atlas.getSymbols and the default atlas.getTickers list but stays readable
 * by its id, and can still hold positions (https://docs.atlas.layerzero.network/trading/market-lifecycle#incidents).
 * The catalog alone would drop its history on a refill, so walk the id range up to the highest listed id instead.
 * Checked 2026-12-04: ids 2^32 + 1 to 2^32 + 27 all resolve, two of them (NEARUSDT-PERP, XAUTUSDT-PERP) unlisted.
 * Ceiling: a closed market with an id above every listed one is missed until a newer market is listed.
 */
export const mapMarkets = async <T>(kind: "perp" | "spot", read: (marketId: number) => Promise<T>): Promise<T[]> => {
  const listed = await atlasRpc("atlas.getSymbols", { kind });
  const listedIds: number[] = listed.map((m: any) => m.marketId).filter(Boolean);
  if (!listedIds.length) throw new Error(`atlas.getSymbols returned no ${kind} markets`);

  const results: T[] = [];
  for (let marketId = FIRST_MARKET_ID[kind]; marketId <= Math.max(...listedIds); marketId++) {
    try {
      results.push(await read(marketId));
    } catch (e: any) {
      if (e.code !== UNKNOWN_MARKET) throw e; // only an id that was never assigned is skipped
    }
  }
  return results;
};

/** Notional volume (USDT) traded on every market of a kind in the window, from 1m candles. */
export const fetchCandleVolume = async (options: FetchOptions, kind: "perp" | "spot"): Promise<number> => {
  const from = options.startTimestamp * 1000; // inclusive
  const end = options.endTimestamp * 1000; // exclusive

  const volumes = await mapMarkets(kind, async (marketId) => {
    let volume = 0;
    // Pages come newest first and can be shorter than `limit`, so page back until one comes back empty.
    for (let to = end; to > from;) {
      const candles = await atlasRpc("atlas.getCandles", { marketId, interval: "1m", from, to, limit: 1000 });
      if (!candles.length) break;
      // Candles are built from public trades (each fill once) and carry base volume `v` but no quote volume, and the
      // trade feed only retains the latest 10,000 trades per market, so per-trade notional is not available for history.
      // Base volume x the candle's average price, per minute, vs the API's own 24h quote volume (2026-12-04):
      // -0.008% across all perp markets, -0.07% on the worst one.
      // Liquidation fills are matched on the book like any other order and cannot be split out of candles
      // (0.3% of the notional of the trades retained on 2026-12-04).
      for (const c of candles) volume += Number(c.v) * (Number(c.o) + Number(c.h) + Number(c.l) + Number(c.c)) / 4;
      to = candles[0].t;
    }
    return volume;
  });

  return volumes.reduce((sum, volume) => sum + volume, 0);
};
