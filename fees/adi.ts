import { FetchOptions, ProtocolType, SimpleAdapter } from "../adapters/types";
import { ADI_START, getAdiMetrics } from "../helpers/adi";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";

const adapter: SimpleAdapter = {
  version: 2,
  protocolType: ProtocolType.CHAIN,
  chains: [CHAIN.ADI],
  start: ADI_START,
  pullHourly: false, // hourly backfills hit the public rpc rate limit during block lookups
  isExpensiveAdapter: true,
  skipBreakdownValidation: true, // gross fees only until settlement costs can be attributed
  fetch: async ({ startTimestamp, endTimestamp, createBalances }: FetchOptions) => {
    const { totalFeesWei, transactionCount, totalGasUsed } = await getAdiMetrics(startTimestamp, endTimestamp);
    const dailyFees = createBalances();
    dailyFees.addGasToken(totalFeesWei, METRIC.TRANSACTION_GAS_FEES);
    return { dailyFees, dailyTransactionsCount: transactionCount, dailyGasUsed: totalGasUsed.toString() };
  },
  methodology: {
    Fees: "Gas paid in ADI on ADI Chain, including gas charged for reverted transactions.",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.TRANSACTION_GAS_FEES]: "Sum of gas used times effective gas price from each transaction receipt.",
    },
  },
};

export default adapter;
