import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { ATLAS_START, fetchDay, usd } from "../fees/perptools";

// Open interest of positions opened through PERPTools, per venue of its API. Long and short positions both count:
// each is a PERPTools user's position, not one side of a contract matched inside PERPTools.
// ATLAS: the positions still open at the end of the UTC day, each market's size x its closing mark price of that day.
// Orderly: the day's average (size x entry price, time-weighted over the day); the API has no closing figure for it.
const chainConfig: Record<string, { venue: "orderly" | "atlas"; field: string; start: string }> = {
    [CHAIN.ORDERLY]: { venue: "orderly", field: "open_interest_usd", start: "2026-02-21" }, // Perptools/Orderly launch
    [CHAIN.LAYERZERO_ZERO]: { venue: "atlas", field: "open_interest_at_end_usd", start: ATLAS_START },
};

// The API answers 503 for a day that is not fully written yet, so the fetch throws instead of storing a partial day.
const fetch = async ({ chain, dateString }: FetchOptions) => {
    const { venue, field } = chainConfig[chain];
    const venues = await fetchDay("perps", dateString);
    return {
        openInterestAtEnd: usd(venues[venue]?.[field], `${venue} ${field}`, dateString),
    };
};

const adapter: SimpleAdapter = {
    version: 1,
    fetch,
    adapter: chainConfig,
    doublecounted: true, // positions live on Orderly and ATLAS, whose open interest is already tracked
};

export default adapter;
