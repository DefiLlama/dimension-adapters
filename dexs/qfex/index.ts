import { PromisePool } from "@supercharge/promise-pool";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import fetchURL, { fetchURLAutoHandleRateLimit } from "../../utils/fetchURL";
import { sleep } from "../../utils/utils";

const BASE_URL = "https://api.qfex.com";
// Frankfurter publishes ECB reference rates; weekend and holiday dates return the latest rate before the date.
const FX_BASE_URL = "https://api.frankfurter.dev/v1";
const MINUTES_PER_DAY = 1440;
const DAILY_CANDLE_RESOLUTION = "1DAY";
const QFEX_API_CONCURRENCY = 2;
const QFEX_SYMBOL_THROTTLE_MS = 500;

interface TakerVolumePoint {
  takerBuyNotional: number;
  takerSellNotional: number;
}

interface OIPoint {
  windowStart: string;
  openInterest: number | null;
}

interface CandlePoint {
  startedAt: string;
  close: string;
}

// use https://api.qfex.com/defillama/metrics?intervalMinutes=1440&fromISO=2026-07-07T11:50:25.000Z&toISO=2026-07-08T11:50:26.000Z 
// if rate the adapter gives wrong data or frequently rate limited
async function fetch(options: FetchOptions) {
  const fromISO = new Date(options.startTimestamp * 1000).toISOString();
  const toISO = new Date(options.endTimestamp * 1000).toISOString();

  const refdataRes = await fetchURL(`${BASE_URL}/refdata`);
  const markets: { symbol: string; quote: string }[] = (refdataRes.data ?? [])
    .filter((s: any) => s.status === "ACTIVE")
    .map((s: any) => {
      const quote = String(s.quote_asset ?? "").toUpperCase();
      if (!quote) throw new Error(`Missing quote asset for QFEX market ${s.symbol}`);
      return { symbol: s.symbol, quote };
    });

  const fxRates: Record<string, number> = { USD: 1 };
  const fxCurrencies = [...new Set(markets.map((m) => m.quote).filter((q) => q !== "USD"))];
  if (fxCurrencies.length > 0) {
    const fxRes = await fetchURL(`${FX_BASE_URL}/${options.dateString}?base=USD&symbols=${fxCurrencies.join(",")}`);
    for (const currency of fxCurrencies) {
      const rate = Number(fxRes.rates?.[currency]);
      if (!Number.isFinite(rate) || rate <= 0) throw new Error(`Missing USD FX rate for ${currency} on ${options.dateString}`);
      fxRates[currency] = rate;
    }
  }

  // no need to handle errors as symbols active today may not be active yesterday
  const { results } = await PromisePool.withConcurrency(QFEX_API_CONCURRENCY).for(markets).process(async ({ symbol, quote }) => {
    const encoded = encodeURIComponent(symbol);
    const usdRate = fxRates[quote];
    const [volRes, oiRes, candleRes] = await Promise.all([
      fetchURLAutoHandleRateLimit(`${BASE_URL}/taker-volume/${encoded}?intervalMinutes=${MINUTES_PER_DAY}&fromISO=${fromISO}&toISO=${toISO}`)
        .then((r) => (r.data ?? []) as TakerVolumePoint[]),
      fetchURLAutoHandleRateLimit(`${BASE_URL}/open-interest/${encoded}?intervalMinutes=${MINUTES_PER_DAY}&fromISO=${fromISO}&toISO=${toISO}`)
        .then((r) => (r.data ?? []) as OIPoint[]),
      fetchURLAutoHandleRateLimit(`${BASE_URL}/candles/${encoded}?resolution=${DAILY_CANDLE_RESOLUTION}&fromISO=${fromISO}&toISO=${toISO}`)
        .then((r) => (r.candles ?? []) as CandlePoint[]),
    ]);

    const dailyVolumeUSD = volRes.reduce((sum, p) => sum + (p.takerBuyNotional ?? 0) + (p.takerSellNotional ?? 0), 0) / usdRate;
    let openInterestAtEndUSD = 0;

    if (oiRes.length > 0) {
      const last = oiRes[oiRes.length - 1];
      const closePrice = Number(candleRes.find((c) => c.startedAt === last.windowStart)?.close);
      const openInterest = Number(last.openInterest);
      if (Number.isFinite(openInterest)) {
        if (!Number.isFinite(closePrice)) throw new Error(`Missing close price for ${symbol}`);
        // QFEX open interest counts both sides of each contract, so halve it for one-sided OI.
        openInterestAtEndUSD = openInterest * closePrice / 2 / usdRate;
      }
    }

    await sleep(QFEX_SYMBOL_THROTTLE_MS);
    return { dailyVolumeUSD, openInterestAtEndUSD };
  });

  const dailyVolume = options.createBalances();
  dailyVolume.addUSDValue(results.reduce((sum, result) => sum + result.dailyVolumeUSD, 0));

  const openInterestAtEnd = options.createBalances();
  openInterestAtEnd.addUSDValue(results.reduce((sum, result) => sum + result.openInterestAtEndUSD, 0));

  return {
    dailyVolume,
    openInterestAtEnd,
  };
}

const methodology = {
  Volume: "Taker notional volume across all perpetual futures markets on QFEX (buy-side + sell-side taker notional, no double-counting of maker volume). Non-USD markets are converted to USD at the daily ECB reference rate for the market's quote currency.",
  OpenInterest: "Open interest is reported in contracts, converted to USD using the matching QFEX candle close and the daily ECB reference rate for non-USD quote currencies, and single-sided.",
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.OFF_CHAIN],
  start: "2026-02-26",
  methodology,
};

export default adapter;
