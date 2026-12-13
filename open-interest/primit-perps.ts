import { SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { httpGet } from "../utils/fetchURL";

const API_BASE = "https://api.primit.io";
// httpGet has no default timeout, so an unreachable host would hang the run.
const REQUEST_TIMEOUT = 10000;

// Primit's position ledger is off-chain. The Avalanche contracts custody collateral
// and emit audit events (TradeRecorder fills, Vault.PositionClosed) but hold no open
// position state, so open interest cannot be reconstructed from chain data.
//
// The endpoint returns USD notional (not a base-asset quantity), counts long and
// short notional together, and publishes only a live figure — so each run records a
// snapshot at collection time. It covers every account holding a position, market
// makers included, as is standard for perpetual venues.
//
// Docs: https://developers.primit.io/futures/usdt-margined/market-rest/open-interest
const fetch = async () => {
  const exchangeInfo = await httpGet(`${API_BASE}/fapi/v1/exchangeInfo`, { timeout: REQUEST_TIMEOUT });
  const symbols: string[] = exchangeInfo.symbols
    .filter((market: any) => market.status === "TRADING")
    .map((market: any) => market.symbol);

  if (!symbols.length) throw new Error("Primit exchangeInfo returned no tradable symbols");

  // `openInterest` is already the USD notional of open positions (the venue sums
  // position size in USD server-side), so no mark-price conversion is applied.
  //
  // Open interest is a sum across every market, so dropping a failed symbol would
  // silently understate the headline figure. Any failure throws and fails the run;
  // the next one picks it up.
  let openInterestAtEnd = 0;
  for (const symbol of symbols) {
    const { openInterest } = await httpGet(`${API_BASE}/fapi/v1/openInterest?symbol=${symbol}`, { timeout: REQUEST_TIMEOUT });
    // The venue sends a numeric string. Number() would turn null or "" into 0, and this
    // live-only snapshot cannot be refilled, so anything else is rejected.
    if (typeof openInterest !== "string" || openInterest.trim() === "") throw new Error(`Primit returned no open interest for ${symbol}: ${JSON.stringify(openInterest)}`);
    const notional = Number(openInterest);
    if (!Number.isFinite(notional) || notional < 0) throw new Error(`Primit returned an invalid open interest for ${symbol}: ${openInterest}`);
    openInterestAtEnd += notional;
  }

  // A zero total is accepted: the symbols come from the venue's own exchangeInfo in the same run.
  return { openInterestAtEnd };
};

const adapter: SimpleAdapter = {
  version: 2,
  // The endpoint exposes only a live figure, so an hourly pull would re-read the
  // same snapshot and the slot aggregation would sum a point-in-time value.
  pullHourly: false,
  fetch,
  chains: [CHAIN.AVAX],
  // Later than dexs/primit-perps (2026-07-16): the endpoint serves only the
  // current figure, so nothing before this adapter went live can be recovered.
  start: "2026-09-01",
  runAtCurrTime: true,
};

export default adapter;
