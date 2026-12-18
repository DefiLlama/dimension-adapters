import { FetchOptions, FetchResult, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import fetchURL from "../../utils/fetchURL";
import pLimit from "p-limit";

const VEST_MARKETS_API = 'https://api-gateway.hz.vestmarkets.com/v3';
const VEST_MARKETS_KLINES_API = 'https://api-gateway.hz.vestmarkets.com/v2/klines';
const limit = pLimit(10);

//https://docs.vestmarkets.com/trading/fees 

const WEEKEND_FOREX_FEE_RATE = 0.025 / 100;
const OVERNIGHT_STOCK_FEE_RATE = 0.05 / 100;
const CRYPTO_FEE_RATE = 0.01 / 100;

async function fetch(options: FetchOptions): Promise<FetchResult> {
    const today = new Date(options.startOfDay * 1000).getUTCDay();
    const isWeekend = today === 6 || today === 0;
    const { symbols } = await fetchURL(`${VEST_MARKETS_API}/exchangeInfo`);

    const WEEKEND_STOCK_FEE_RATE = (options.startOfDay >= 1764374400 ? 0.1 : 1) / 100;

    const symbolsByCategory = symbols.reduce((acc: any, curr: any) => {
        acc[curr.asset].push(curr.symbol);
        return acc;
    }, { stock: [], crypto: [], forex: [] });


    const fetchInChunks = async (category: string) => {
        const symbols = symbolsByCategory[category];
        const MAX_SYMBOLS_PER_REQUEST = 100;
        const chunks:any[] = []
        for (let i = 0; i < symbols.length; i += MAX_SYMBOLS_PER_REQUEST)
            chunks.push(symbols.slice(i, i + MAX_SYMBOLS_PER_REQUEST));

        const results:any[] = [];

        for (const chunk of chunks) {
            const url = `${VEST_MARKETS_API}/ticker/24hr?symbols=${chunk.join(",")}`;

            const { tickers } = await fetchURL(url);
            results.push(...tickers);
        }

        return results;
    }

    const [stockTradeDate, cryptoTradeData, forexTradeData] = await Promise.all(Object.keys(symbolsByCategory).map((category: string) => fetchInChunks(category)));

    const getQuoteTotalVolume = (tradeData: any) => tradeData.reduce((acc: number, curr: any) => acc + +curr.quoteVolume, 0);

    const cryptoPerpFees = getQuoteTotalVolume(cryptoTradeData) * CRYPTO_FEE_RATE;

    const forexPerpFees = getQuoteTotalVolume(forexTradeData) * (isWeekend ? WEEKEND_FOREX_FEE_RATE : 0);

    let stockPerpFees = 0;
    if (isWeekend) stockPerpFees = getQuoteTotalVolume(stockTradeDate) * WEEKEND_STOCK_FEE_RATE;
    else {
        const overNightTradeData = await Promise.all(symbolsByCategory.stock.map((stock: string) => limit(() => fetchURL(`${VEST_MARKETS_KLINES_API}?symbol=${stock}&interval=1d`))));
        for(const candleSticks of overNightTradeData) {
            const todaysData = candleSticks.data.find((data: any) => data[0] === options.startOfDay * 1000);
            if(!todaysData){
                throw new Error(`No data found for ${options.dateString}`);
            }
            const quoteVolume = +todaysData[5] * +todaysData[4];
            stockPerpFees += quoteVolume * OVERNIGHT_STOCK_FEE_RATE;
        }
    }

    const dailyFees = cryptoPerpFees + forexPerpFees + stockPerpFees

    return {
        dailyFees,
        dailyRevenue: 0,
        dailySupplySideRevenue: dailyFees
    }
}

const methodology = {
    Fees: "Trading Fees paid by perp market traders",
    Revenue: "No Revenue",
    SupplySideRevenue: "All the fees goes to liquidity providers",
};

const adapter: SimpleAdapter = {
    fetch,
    chains: [CHAIN.OFF_CHAIN],
    methodology,
    start: '2025-01-01'
};

export default adapter;
