import { Adapter, FetchV2 } from "../../adapters/types";
import { httpGet } from "../../utils/fetchURL";
import { CHAIN } from "../../helpers/chains";

const statisticsEndpoint = "https://backend.swap.coffee/v1/statistics/generic"

// The API misprices swaps in these windows (UTC), single swaps are valued at up to $2.66B
const MISPRICED_WINDOWS = [
    { from: '2026-12-28T09:00:00Z', to: '2026-12-28T12:00:00Z' },
]

const isMispriced = (startTimestamp: number, endTimestamp: number) =>
    MISPRICED_WINDOWS.some(({ from, to }) => startTimestamp < Date.parse(to) / 1e3 && endTimestamp > Date.parse(from) / 1e3)

const fetch: FetchV2 = async ({startTimestamp, endTimestamp}) => {
    if (isMispriced(startTimestamp, endTimestamp)) return { dailyVolume: 0, dailyFees: 0 }

    const statistics = await httpGet(
        statisticsEndpoint,
        {
            params: {
                from: startTimestamp,
                to: endTimestamp - 1
            }
        })

    return {
        dailyVolume: statistics?.volume,
        dailyFees: statistics?.fees,
    };
}

const adapter: Adapter = {
    version: 2,
    pullHourly: true,
    adapter: {
        [CHAIN.TON]: {
            fetch,
            start: '2024-06-09',
        },
    }
}

export default adapter;
