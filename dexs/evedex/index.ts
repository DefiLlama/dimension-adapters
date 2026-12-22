import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import fetchURL, { fetchURLAutoHandleRateLimit } from "../../utils/fetchURL";
import { PromisePool } from "@supercharge/promise-pool";
import { sleep } from "../../utils/utils";

const MARKETS_ENDPOINT = "https://exchange-api.evedex.com/api/market/instrument";
const OHLCV_ENDPOINT = "https://market-data-api.evedex.com/api/history";

// Candles before these times are copied from another exchange, not Evedex trades
const TRADING_START: Record<string, number> = {
    SOXLUSD: Date.parse("2026-12-21T15:00:00Z"),
};

async function fetch(options: FetchOptions) {
    const dailyVolume = options.createBalances();
    const marketsData = await fetchURL(MARKETS_ENDPOINT);
    const markets = marketsData.map(market => market.name);

    const after = new Date(options.startOfDay * 1000).toISOString();
    const before = new Date(options.endTimestamp * 1000).toISOString();

    await PromisePool.withConcurrency(1)
        .for(markets)
        .handleError((error) => { throw error; })
        .process(async (market) => {
            const ohlcvData = await fetchURLAutoHandleRateLimit(`${OHLCV_ENDPOINT}/${market}/list?after=${after}&before=${before}&group=1h`);
            const from = Math.max(options.startOfDay * 1000, TRADING_START[market] ?? 0);
            const todaysData = ohlcvData.filter(data => data[0] >= from && data[0] < options.endTimestamp * 1000);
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