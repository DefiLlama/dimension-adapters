import { CHAIN } from "../helpers/chains";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { httpGet } from "../utils/fetchURL";

// Planemo Trading (https://www.planemotrading.xyz, https://x.com/PlanemoTrading): an algorithmic trading platform whose
// orders on perp venues carry Planemo Trading's builder code. This adapter reports volume only, on every chain.
// Planemo Trading's API serves each venue's own builder data, per UTC day, for days that are over: it refuses a day
// until 2 hours after it ends (HTTP 425), and the adapter throws on any missing or invalid answer.
const API = "https://stats.planemotrading.xyz/v1";

// Extended: the volume of the trades that carry Planemo Trading's builder code, summed per UTC day from Extended's
// builder trade history (GET https://api.starknet.extended.exchange/api/v1/builder/trades), which only the builder's
// account can read. Extended's public builder dashboard serves only the last ~31 days. Extended moved from Starknet
// to Arc on 2026-10-22, as in dexs/extended; the runner still runs the deadFrom day, so 2026-10-21 is the last
// Starknet day.

// Ondo Perps: the orders carry the builder code "planemo-trading". Ondo attributes every fill of such an order to the
// code in its builder code report (GET https://api.ondoperps.xyz/v1/builder_code/stats), which only the code owner's
// account can read; the API serves the report's daily totalVolume unchanged. 2026-08-12 is the first day with volume.

const fetchVenue = (venue: string) => async (options: FetchOptions) => {
  const day = await httpGet(`${API}/${venue}/daily?date=${options.dateString}`);
  if (day?.status !== "ok" || day.date !== options.dateString)
    throw new Error(`Planemo Trading API has no ${venue} volume for ${options.dateString}`);
  const { dailyVolume } = day;
  if (typeof dailyVolume !== "number" || !Number.isFinite(dailyVolume) || dailyVolume < 0)
    throw new Error(`Planemo Trading API returned an invalid ${venue} volume for ${options.dateString}`);
  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 1,
  adapter: {
    [CHAIN.STARKNET]: { fetch: fetchVenue("extended"), start: "2025-11-29", deadFrom: "2026-10-21" },
    [CHAIN.ARC]: { fetch: fetchVenue("extended"), start: "2026-10-22" },
    [CHAIN.OFF_CHAIN]: { fetch: fetchVenue("ondo-perps"), start: "2026-08-12" },
  },
  methodology: {
    Volume: "Value of the perpetual futures trades placed through Planemo Trading on Ondo Perps and Extended, as each exchange attributes them to Planemo Trading's builder code.",
  },
  doublecounted: true, // the trades are already counted in the Ondo Perps and Extended listings
};

export default adapter;
