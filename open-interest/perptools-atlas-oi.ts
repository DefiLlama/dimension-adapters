import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import fetchURL from "../utils/fetchURL";

const API_BASE = "https://app.perptools.ai/api";

const fetch = async ({ dateString }: FetchOptions) => {
  const data = await fetchURL(`${API_BASE}/v1/analytics/perps/daily?date=${dateString}`);
  const openInterestAtEnd = data.venues.atlas.open_interest_at_end_usd; // null until the day is fully imported
  if (openInterestAtEnd == null || isNaN(openInterestAtEnd)) throw new Error(`No ATLAS open interest from the PERPTools API for ${dateString}`);
  return { openInterestAtEnd: Number(openInterestAtEnd) };
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.LAYERZERO_ZERO],
  start: "2026-12-14", // earlier ATLAS positions were PERPTools' own tests
  doublecounted: true, // also counted in LayerZero ATLAS
  methodology: {
    OpenInterest:
      "Notional value of the LayerZero ATLAS perpetual positions opened through PERPTools that are still open at the end of the day, at each market's closing mark price. Long and short positions both count.",
  },
};

export default adapter;
