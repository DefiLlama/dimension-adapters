import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { METRIC } from "../helpers/metrics";
import { getSmartxBalances, prefetchSmartx, smartxChains } from "../helpers/smartx";

const fetch = async (options: FetchOptions) => ({ dailyFees: getSmartxBalances(options, "fees", METRIC.TRADING_FEES) });

const adapter: SimpleAdapter = {
  version: 1, // Allium indexes Solana with a lag that fails most hourly runs
  fetch,
  prefetch: prefetchSmartx,
  adapter: smartxChains,
  dependencies: [Dependencies.ALLIUM],
  skipBreakdownValidation: true, // fees only: SmartX pays referrers a share of the fees that is not tracked yet
  methodology: {
    Fees: "Trading fees paid by SmartX app users on spot trades: 0.5% on standard tokens and 0.05% on major assets and tokenized stocks during the public beta (1% and 0.1% after it), with a $0.10 minimum and 10% off for referred users. Includes the share SmartX pays to referrers, and excludes network fees and prediction-market fees.",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.TRADING_FEES]: "Fees users pay in USDC on each Solana swap, and on trades of tokens on other chains, counted on the token's chain.",
    },
  },
};

export default adapter;
