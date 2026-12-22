import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import fetchURL, { fetchURLAutoHandleRateLimit } from "../../utils/fetchURL";
import { PromisePool } from "@supercharge/promise-pool";
import { sleep } from "../../utils/utils";

const MARKETS_ENDPOINT = "https://exchange-api.evedex.com/api/market/instrument";
const OHLCV_ENDPOINT = "https://market-data-api.evedex.com/api/history";

async function fetch(options: FetchOptions) {
    const dailyVolume = options.createBalances();
    const marketsData = await fetchURL(MARKETS_ENDPOINT);
    const markets = marketsData
        .filter((market: any) => market.type === "perpetual-futures")
        .map((market: any) => market.name);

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
    Volume: "Daily perpetual futures trading volume across Evedex's perpetual-futures markets from its OHLCV API (USD notional, halved to count taker volume only).",
}

const adapter: SimpleAdapter = {
    fetch,
    chains: [CHAIN.OFF_CHAIN],
    start: "2025-06-30",
    methodology,
};

export default adapter;
