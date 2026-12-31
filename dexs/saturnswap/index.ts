import fetchURL from "../../utils/fetchURL";
import { CHAIN } from "../../helpers/chains";
import { FetchOptions, FetchResultVolume, SimpleAdapter } from "../../adapters/types";

const badDataDates = ['2026-09-25']

const fetch = async (options: FetchOptions): Promise<FetchResultVolume> => {
    if (badDataDates.includes(options.dateString)) {
        return {
            dailyVolume: '0',
        };
    }
    const startOfDay = options.startOfDay;
    const response = await fetchURL(`https://api.saturnswap.io/v1/defillama/volume?timestamp=${startOfDay}`);
    return {
        dailyVolume: response.volume.volume.toString(),
    };
};

const adapter: SimpleAdapter = {
    version: 1, // daily stats keyed by day
    fetch,
    chains: [CHAIN.CARDANO],
    start: '2024-06-13',
    deadFrom: '2026-12-21', // taken offline after its server provider was breached (notice on saturnswap.io); last fill 2026-12-20
};

export default adapter;
