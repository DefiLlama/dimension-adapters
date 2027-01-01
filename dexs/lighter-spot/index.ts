import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { httpGet, fetchURLAutoHandleRateLimit } from "../../utils/fetchURL";
import { sleep } from "../../utils/utils";

const chainConfig: Record<string, { API: string; start: string }> = {
  [CHAIN.ZK_LIGHTER]: {
    API: "https://mainnet.zklighter.elliot.ai/api/v1",
    start: "2025-12-06", // earliest candlestick data available
  },
  [CHAIN.ROBINHOOD]: {
    API: "https://api.rh.lighter.xyz/api/v1",
    start: "2026-06-26",
  },
}

const fetch = async (options: FetchOptions) => {
  let dailyVolume = 0;
  const { API } = chainConfig[options.chain];
  const start = options.startOfDay;

  // Get all markets
  const markets = await httpGet(`${API}/orderBooks?market_id=255`);
  options.api.log('Lighter markets #', markets?.order_books?.length || 0);

  // Spot markets only; new perps use ids >= 4095, so filter on market_type, not the id range
  const filteredMarkets = markets.order_books.filter(({ market_type }: any) => market_type === 'spot');
  options.api.log('Spot markets #', filteredMarkets?.length || 0);

  // One request at a time, 750ms apart: Lighter allows 80 candle requests a minute per IP (weight 300 of 24,000) and
  // answers 429 above that, https://docs.lighter.xyz/developers/reference/rate-limits. A market that fails throws.
  for (const { market_id } of filteredMarkets) {
    const params = {
      market_id,
      resolution: "1d",
      start_timestamp: start,
      end_timestamp: start + 1,
      count_back: 1,
    }
    const url = `${API}/candles?${new URLSearchParams(params as any).toString()}`;
    const data = await fetchURLAutoHandleRateLimit(url);

    dailyVolume += Number(data?.c?.[0]?.V || 0); // already in $
    await sleep(750);
  }

  return { dailyVolume, };
};

const methodology = {
  Volume:
    "Daily trading volume is taken from Lighter's candlestick API (`resolution=1d`). `volume1` is already reported in USD notional.",
};

const adapter: SimpleAdapter = {
  fetch,
  adapter: chainConfig,
  methodology,
};

export default adapter;
