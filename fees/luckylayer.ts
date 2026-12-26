import type { SimpleAdapter } from "../adapters/types";
import { source, totals } from "../aggregators/luckylayer/api";

const gross = "Swap Fees";
const returned = "Swap Fees Refunded To Traders";
const kept = "Swap Fees To LuckyLayer";
const adapter: SimpleAdapter = {
  ...source(),
  // A doubled refund can exceed the day's fees. The loader reads
  // gross fees and refunds in raw input units and calculates the difference.
  allowNegativeValue: true,
  fetch: async (options) => {
    const { fees, refunds, revenue } = await totals(options);
    const amount = (value: number, label: string) => {
      const balances = options.createBalances();
      balances.addUSDValue(value, label);
      return balances;
    };
    return {
      dailyFees: amount(fees, gross),
      dailyUserFees: amount(fees, gross),
      dailySupplySideRevenue: amount(refunds, returned),
      dailyRevenue: amount(revenue, kept),
      dailyProtocolRevenue: amount(revenue, kept),
    };
  },
  methodology: {
    Fees: "Recorded LuckyLayer fees on priced same-chain swaps. Early EVM coverage omits builds without rolls.",
    UserFees: "Gross fees paid by traders before LuckyLayer refunds.",
    Revenue: "Recorded fees less refunds attributed to the swap day, including double refunds and pending payouts.",
    ProtocolRevenue: "All net fees accrue to LuckyLayer.",
    SupplySideRevenue: "Refunds to traders, valued using the same price as the original fee.",
  },
  breakdownMethodology: {
    Fees: { [gross]: "Gross LuckyLayer fees in input tokens." },
    UserFees: { [gross]: "Trader fees before refunds." },
    Revenue: { [kept]: "Fees net of trader refunds." },
    ProtocolRevenue: { [kept]: "Net fees retained by LuckyLayer." },
    SupplySideRevenue: { [returned]: "Fee refunds attributed to the swap day." },
  },
};
export default adapter;
