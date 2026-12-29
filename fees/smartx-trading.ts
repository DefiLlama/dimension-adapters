import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { METRIC } from "../helpers/metrics";
import { FeesReportingMode, fetchSmartXFees, prefetchSmartX, SMARTX_CHAIN_CONFIG } from "../helpers/smartx";

const reporting: FeesReportingMode = {
  mode: "gross_fees_only",
  reason: "off-chain referral rebates and creator shares cannot be verified by chain",
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: false, // Allium's solana.dex.trades lags the chain by 1–2.5 hours.
  dependencies: [Dependencies.ALLIUM],
  isExpensiveAdapter: true,
  adapter: structuredClone(SMARTX_CHAIN_CONFIG),
  prefetch: (options: FetchOptions): Promise<any> => prefetchSmartX("fees", options),
  fetch: fetchSmartXFees,
  skipBreakdownValidation: true, // The public sources cannot separate retained fees from off-chain payouts.
  methodology: {
    Fees: `Gross spot trading fees include USDC paid directly on Solana and app fees collected through Relay, with net revenue omitted because ${reporting.reason}.`,
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.TRADING_FEES]: "SmartX trading fees paid on sponsored Solana USDC swaps and through Relay on the traded asset’s chain, excluding withdrawals and network fees.",
    },
  },
};

export default adapter;
