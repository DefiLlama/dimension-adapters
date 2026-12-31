import type { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { httpGet } from "../../utils/fetchURL";

// Rhea's API has no timestamp and repeats this exact value while its cross-chain stats are frozen
const FROZEN_VOLUME = 18868.79313729035;

const getRheaCrossChainVolume = async () => {
    const volume = (await httpGet('https://api.ref.finance/get_cross_chain_total_volume_24h')).data;
    if (Number(volume) === FROZEN_VOLUME) throw new Error('rhea-cross-chain: the API is still returning its frozen 24h volume');
    return volume;
}

const adapter: SimpleAdapter = {
    adapter: {
        [CHAIN.NEAR]: {
            runAtCurrTime: true,
            fetch: async () => {
                const volume24 = await getRheaCrossChainVolume();
                return {
                    dailyVolume: volume24,
                }
            }
        }
    }
};

export default adapter;