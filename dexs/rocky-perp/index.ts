import { CHAIN } from "../../helpers/chains";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import fetchURL from "../../utils/fetchURL";

const API_URL = "https://api.rocky.exchange/fapi/v1";
const USD_QUOTE_ASSETS = ["USDT", "USDC", "USDCX", "CUSD"];

const fetch = async (options: FetchOptions) => {
  const { symbols } = await fetchURL(`${API_URL}/exchangeInfo`);
  const usdMarkets = symbols.filter(({ quoteAsset }: any) => USD_QUOTE_ASSETS.includes(quoteAsset.toUpperCase()));

  const candlesByMarket = await Promise.all(
    usdMarkets.map(({ symbol }: any) => fetchURL(`${API_URL}/klines?symbol=${symbol}&interval=1d&limit=1000`))
  );
  const candles = candlesByMarket.flat();
  if (!candles.length) throw new Error("Rocky perp klines returned no candles");

  // Days without trades have no candle, so they count as 0
  const bothSidesVolume = candles
    .filter(([openTime]: any) => openTime === options.startOfDay * 1000)
    .reduce((sum: number, candle: any) => sum + Number(candle[7]), 0);

  // Rocky counts every fill twice, once per side
  return { dailyVolume: bothSidesVolume / 2 };
};

const methodology = {
  Volume: "Notional value of all perpetual trades on Rocky's USD-quoted markets, from the exchange's daily candles. Rocky counts each trade once for the buyer and once for the seller, so the total is halved.",
};

const adapter: SimpleAdapter = {
  version: 1, // hourly candles are only kept for ~2 months, daily ones cover the full history
  fetch,
  chains: [CHAIN.CANTON],
  start: "2026-07-02", // earlier candles are pre-launch data with a constant trade count per day
  methodology,
};

export default adapter;
