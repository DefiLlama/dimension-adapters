import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { ATLAS_START, fetchDay, usd } from "../fees/perptools";

// Both venues report the day's average open interest of positions opened through PERPTools (on ATLAS: size x entry
// price, time-weighted over the day). The API answers 503 for a day that is not fully written yet.
const fetchVenue = (venue: "orderly" | "atlas") => async ({ dateString }: FetchOptions) => {
    const venues = await fetchDay("perps", dateString);
    return {
        openInterestAtEnd: usd(venues[venue]?.open_interest_usd, `${venue} open_interest_usd`, dateString),
    };
};

const adapter: SimpleAdapter = {
    version: 1,
    adapter: {
        [CHAIN.ORDERLY]: { fetch: fetchVenue("orderly"), start: "2026-02-21" }, // Perptools/Orderly launch
        [CHAIN.LAYERZERO_ZERO]: { fetch: fetchVenue("atlas"), start: ATLAS_START },
    },
    doublecounted: true, // positions live on Orderly and ATLAS, whose open interest is already tracked
};

export default adapter;
