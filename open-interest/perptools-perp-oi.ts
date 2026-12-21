import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import fetchURL from "../utils/fetchURL";

const API_BASE = "https://app.perptools.ai/api";
// PERPTools users are migrating from Orderly to LayerZero ATLAS (open-interest/perptools-atlas-oi.ts), and the
// PERPTools API has Orderly open interest through this day only.
const LAST_DAY = "2026-12-18";

const fetch = async (options: FetchOptions) => {
    // The API answers 0 after the last day, which is not an open interest figure: nothing is stored past it.
    if (options.dateString > LAST_DAY) throw new Error(`No Orderly open interest from the PERPTools API after ${LAST_DAY}`);
    const url = `${API_BASE}/v1/oi/daily?date=${options.dateString}`;
    const data = await fetchURL(url);

    if (isNaN(data.open_interest_usd) || data.open_interest_usd < 0) {
        throw new Error(`Invalid open interest from API: ${data.open_interest_usd} for date ${options.dateString}`);
    }

    return {
        openInterestAtEnd: data.open_interest_usd,
    };
};

const adapter: SimpleAdapter = {
    version: 1,
    fetch,
    chains: [CHAIN.ORDERLY],
    start: "2026-02-21", // Perptools/Orderly launch
};

export default adapter;
