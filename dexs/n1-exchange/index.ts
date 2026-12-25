import { PromisePool } from "@supercharge/promise-pool";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import fetchURL from "../../utils/fetchURL";

const N1_API = "https://api-mainnet.n1.xyz";
const ONE_DAY = 24 * 60 * 60;

interface N1Market {
  marketId: number;
  symbol: string;
}

async function fetchVolume({ symbol }: N1Market, { startTimestamp, endTimestamp }: FetchOptions): Promise<number> {
  const candles = await fetchURL(`${N1_API}/tv/history?symbol=${symbol}&resolution=1&from=${startTimestamp}&to=${endTimestamp}`);
  if (candles.s === "no_data") return 0;
  if (candles.s !== "ok") throw new Error(`N1 returned no candles for ${symbol}`);
  return candles.v.reduce((sum: number, quoteVolume: number) => sum + quoteVolume, 0);
}

async function fetchOpenInterest({ marketId, symbol }: N1Market): Promise<number> {
  const { indexPrice, perpStats } = await fetchURL(`${N1_API}/market/${marketId}/stats`);
  const openInterest = perpStats.open_interest;
  // Frozen markets have no index price and no open interest
  if (openInterest === 0) return 0;
  if (openInterest === null || indexPrice === null) throw new Error(`N1 returned null open interest or index price for ${symbol}`);
  return openInterest * indexPrice;
}

async function sumMarkets(markets: N1Market[], fetchMarket: (market: N1Market) => Promise<number>): Promise<number> {
  const { results } = await PromisePool
    .withConcurrency(5)
    .for(markets)
    .handleError(async (error) => { throw error; })
    .process(fetchMarket);
  return results.reduce((sum, value) => sum + value, 0);
}

async function fetch(options: FetchOptions) {
  const { markets }: { markets: N1Market[] } = await fetchURL(`${N1_API}/info`);

  const dailyVolume = await sumMarkets(markets, (market) => fetchVolume(market, options));
  if (!dailyVolume) throw new Error("N1 returned no volume");

  // The API only serves live open interest, so past days are left without it
  const isRecent = Date.now() / 1000 - options.endTimestamp < ONE_DAY;
  if (!isRecent) return { dailyVolume };

  return { dailyVolume, openInterestAtEnd: await sumMarkets(markets, fetchOpenInterest) };
}

const adapter: SimpleAdapter = {
  version: 2,
  // Open interest is a live snapshot, hourly slices would add it up 24 times
  pullHourly: false,
  fetch,
  chains: [CHAIN.N1],
  start: "2025-12-08",
  methodology: {
    Volume: "Notional value of all perpetual trades on N1 Exchange, across order book and RFQ (.PRIME) markets, counted once per trade.",
    OpenInterest: "Notional value of positions open at the end of the period across all N1 Exchange perpetual markets, at the index price.",
  },
};

export default adapter;
