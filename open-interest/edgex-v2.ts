import { FetchOptions, SimpleAdapter } from "../adapters/types"
import { CHAIN } from "../helpers/chains";
import fetchURL from "../utils/fetchURL";

const openInterestEndpoint = "https://edgex-prod-v2.edgex.exchange/api/v2/public/quote/getTicketSummary?period=LAST_DAY_1"

const fetch = async (options: FetchOptions) => {
    if (Math.abs(Date.now() - options.endTimestamp * 1000) > 24 * 60 * 60 * 1000)
        throw new Error(`edgeX v2 only serves current open interest; refusing to store it for ${options.dateString}`)
    const openInterest = await fetchURL(openInterestEndpoint);
    const openInterestAtEnd = openInterest?.data?.tickerSummary?.openInterest;
    if (openInterestAtEnd === undefined || openInterestAtEnd === null || openInterestAtEnd === '') {
        throw new Error(`No open interest data found for ${options.dateString} in edgeX v2 response`);
    }
    // edgeX's openInterest is already one-sided: a single fill moves it by the fill size
    return { openInterestAtEnd: Number(openInterestAtEnd) };
}

const adapter: SimpleAdapter = {
    version: 2,
    pullHourly: false, // OI is a snapshot; hourly records would be summed into the daily value
    chains: [CHAIN.EDGEX],
    fetch,
    runAtCurrTime: true,
    methodology: {
        OpenInterest: "Current open interest in USD across all edgeX perpetual markets, from edgeX's ticker summary. The field counts each open contract once.",
    },
}

export default adapter;
