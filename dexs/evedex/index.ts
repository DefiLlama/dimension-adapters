import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import fetchURL, { fetchURLAutoHandleRateLimit } from "../../utils/fetchURL";
import { PromisePool } from "@supercharge/promise-pool";
import { sleep } from "../../utils/utils";

const MARKETS_ENDPOINT = "https://exchange-api.evedex.com/api/market/instrument";
const OHLCV_ENDPOINT = "https://market-data-api.evedex.com/api/history";

// SOXLUSD OHLCV candles are corrupt on Evedex's API: 2026-12-21 reports $38.6B one-sided
// (1d candle v5 $77.16B) and 2026-12-14..18 report $65-94B/day, while the instrument's own
// live 24h volume is ~$3.1M and all 84 other instruments combined are ~$1.8B. Exclude it
// until Evedex fixes the series (incident dimension-adapters:evedex:dv:spike).
const EXCLUDED_MARKETS = new Set(["SOXLUSD"]);

async function fetch(options: FetchOptions) {
    const dailyVolume = options.createBalances();
    const marketsData = await fetchURL(MARKETS_ENDPOINT);
    const markets = marketsData.map(market => market.name).filter(market => !EXCLUDED_MARKETS.has(market));

    const after = new Date(options.startOfDay * 1000).toISOString();
    const before = new Date(options.endTimestamp * 1000).toISOString();

    await PromisePool.withConcurrency(1)
        .for(markets)
        .process(async (market) => {
            const ohlcvData = await fetchURLAutoHandleRateLimit(`${OHLCV_ENDPOINT}/${market}/list?after=${after}&before=${before}&group=1h`);
            const todaysData = ohlcvData.filter(data => data[0] >= options.startOfDay * 1000 && data[0] < options.endTimestamp * 1000);
            dailyVolume.addUSDValue(todaysData.reduce((acc: number, data: any) => acc + data[5] / 2, 0)); //They count both maker and taker volume in candles
            await sleep(1000);
        });

    return {
        dailyVolume,
    }
}

const methodology = {
    Volume: "Daily trading volume is taken from Evedex's OHLCV API (volume is already reported in USD notional).",
}

const adapter: SimpleAdapter = {
    fetch,
    chains: [CHAIN.OFF_CHAIN],
    start: "2025-06-30",
    methodology,
};

export default adapter;
