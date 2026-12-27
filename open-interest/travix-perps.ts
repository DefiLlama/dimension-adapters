import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import fetchURL from "../utils/fetchURL";

const MARKETS_API = "https://beta.perp.travix.finance/api/v1/contract/pairs";

const fetch = async (options: FetchOptions) => {
  const { contracts } = await fetchURL(MARKETS_API);
  if (!contracts?.length) throw new Error("Travix returned no markets");

  const openInterestAtEnd = options.createBalances();
  for (const market of contracts) {
    // Gross notional counts longs and shorts, so half of it is the one-sided open interest.
    openInterestAtEnd.addUSDValue(Number(market.open_interest_gross_notional_usd) / 2);
  }

  return { openInterestAtEnd };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: false, // The API only serves current open interest.
  runAtCurrTime: true,
  fetch,
  chains: [CHAIN.TRAVIX],
  methodology: {
    OpenInterest: "Current USD open interest across all Travix perpetual markets, counting each matched position once.",
  },
};

export default adapter;
