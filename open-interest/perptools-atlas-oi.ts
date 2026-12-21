import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import fetchURL from "../utils/fetchURL";

const API_BASE = "https://app.perptools.ai/api";

// Open interest of the LayerZero ATLAS positions opened through PERPTools (orders carrying its Builder ID), from the
// PERPTools API: the positions still open at 24:00 UTC, each market's size at its closing mark price of that day.
// Long and short positions both count: each is a PERPTools user's position, so this is not the one-sided contract
// count of the ATLAS total in open-interest/layerzero-atlas-perps-oi.ts.
const fetch = async ({ dateString }: FetchOptions) => {
  // The API answers 503 for a day that is not fully imported or has no closing mark price yet: fetchURL throws and
  // no partial day is stored.
  const data = await fetchURL(`${API_BASE}/v1/analytics/perps/daily?date=${dateString}`);
  const value = data?.venues?.atlas?.open_interest_at_end_usd;
  // The API sends a decimal string. Number() also reads null, booleans, blank strings and "0x10" as numbers, so
  // anything that is not written as a plain decimal is refused first.
  const isDecimalString = typeof value === "string" && /^\s*(\d+\.?\d*|\.\d+)\s*$/.test(value);
  const openInterestAtEnd = Number(value);
  if (!isDecimalString || !Number.isFinite(openInterestAtEnd) || openInterestAtEnd < 0) {
    throw new Error(`Invalid ATLAS open interest from the PERPTools API for ${dateString}: ${value}`);
  }

  return { openInterestAtEnd };
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.LAYERZERO_ZERO],
  start: "2026-12-14", // PERPTools moved its perps trading from Orderly to LayerZero ATLAS
  doublecounted: true, // the same positions are counted in LayerZero ATLAS
  methodology: {
    OpenInterest:
      "Notional value of the LayerZero ATLAS perpetual positions opened through PERPTools that are still open at the end of the day, at each market's closing mark price. Long and short positions both count.",
  },
};

export default adapter;
