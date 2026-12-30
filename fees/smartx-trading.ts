import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { METRIC } from "../helpers/metrics";
import { getSmartxBalances, prefetchSmartx, smartxChains } from "../helpers/smartx";

const REFERRAL_REWARDS = "Trading Fees To Referrers";

const fetch = async (options: FetchOptions) => {
  const dailyFees = getSmartxBalances(options, "fees", METRIC.TRADING_FEES);
  const dailySupplySideRevenue = getSmartxBalances(options, "referrals", REFERRAL_REWARDS);
  const dailyRevenue = dailyFees.clone();
  dailyRevenue.subtract(dailySupplySideRevenue, METRIC.TRADING_FEES);

  return { dailyFees, dailyUserFees: dailyFees, dailySupplySideRevenue, dailyRevenue, dailyProtocolRevenue: dailyRevenue };
};

const adapter: SimpleAdapter = {
  version: 1, // Allium indexes Solana with a lag that fails most hourly runs
  fetch,
  prefetch: prefetchSmartx,
  adapter: smartxChains,
  dependencies: [Dependencies.ALLIUM],
  allowNegativeValue: true, // referral commissions of all chains are paid on Solana and can cover several days of fees
  methodology: {
    Fees: "Trading fees paid by SmartX app users on spot trades: 0.5% on standard tokens and 0.05% on major assets and tokenized stocks during the public beta (1% and 0.1% after it), with a $0.10 minimum and 10% off for referred users. Includes the share SmartX pays to referrers, and excludes network fees and prediction-market fees.",
    UserFees: "All trading fees are paid by the trader.",
    SupplySideRevenue: "Commissions SmartX pays to referrers, starting at 30% of the fees of the users they referred, counted on the day they are paid out in USDC on Solana (daily, from 10 USDC per referrer).",
    Revenue: "Trading fees minus the referral commissions paid out.",
    ProtocolRevenue: "Trading fees minus the referral commissions paid out, all kept by SmartX.",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.TRADING_FEES]: "Fees users pay in USDC on each Solana swap, and on trades of tokens on other chains, counted on the token's chain.",
    },
    UserFees: {
      [METRIC.TRADING_FEES]: "Trading fees paid by the trader.",
    },
    SupplySideRevenue: {
      [REFERRAL_REWARDS]: "USDC sent to referrers by the SmartX wallet that pays commissions, for trades on all chains.",
    },
    Revenue: {
      [METRIC.TRADING_FEES]: "Trading fees minus referral commissions; commissions of all chains are subtracted on Solana, where they are paid.",
    },
    ProtocolRevenue: {
      [METRIC.TRADING_FEES]: "Trading fees minus referral commissions, kept by SmartX.",
    },
  },
};

export default adapter;
