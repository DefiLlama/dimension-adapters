import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import fetchURL from "../utils/fetchURL";

// Public Exchange OS market API (OKX Onchain Perps, matched on X Layer TradeZone; orders browsable at oklink.com/x-layer/tradezone)
const API = "https://www.okx.com/api/v5/exchangeos/market";
const CANDLE_LIMIT = 300;

async function get(path: string) {
  const res = await fetchURL(`${API}/${path}`);
  if (res.code !== "0") throw new Error(`exchangeos ${path}: ${res.code} ${res.msg}`);
  return res.data;
}

const fetch = async (options: FetchOptions) => {
  const start = options.startTimestamp * 1000;
  const end = options.endTimestamp * 1000;
  const instruments = await get("instruments?marketType=PERP");
  let dailyVolume = 0;

  for (const { assetId } of instruments) {
    // 1H candles: [ts, o, h, l, c, vol, volCcy (USD notional), volCcyQuote, confirm]; `after` returns candles older than end
    const candles = await get(`candles?assetId=${assetId}&bar=1H&limit=${CANDLE_LIMIT}&after=${end}`);
    if (candles.length === CANDLE_LIMIT && Number(candles[candles.length - 1][0]) > start)
      throw new Error(`exchangeos candles for ${assetId} do not reach back to ${start}`);

    for (const c of candles) {
      if (Number(c[0]) < start || Number(c[0]) >= end) continue;
      if (c[8] !== "1") throw new Error(`exchangeos candle ${assetId} ${c[0]} not confirmed yet`);
      dailyVolume += Number(c[6]);
    }
  }

  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.XLAYER],
  start: "2026-12-10", // real-money perps listed 2026-12-10, earlier TradeZone activity was a points phase
  methodology: {
    Volume: "USD notional of perpetual trades on OKX Onchain Perps (X Layer Exchange OS), counted once per trade, from the public Exchange OS hourly candles.",
  },
};

export default adapter;
