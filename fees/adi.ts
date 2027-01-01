import { FetchOptions, ProtocolType, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { createUrlRpcSenders, fetchEvmChainMetricsFromOptions } from "../helpers/evmChainFees";
import { METRIC } from "../helpers/metrics";

const metricConfig = {
  chain: CHAIN.ADI,
  rpcSenders: createUrlRpcSenders(["https://rpc.adifoundation.ai"]), // adi.drpc.org free plan rejects JSON-RPC batches over 3 calls
  feeHistoryScreenSize: 100,
};

const fetch = async (options: FetchOptions) => {
  const { totalFeesWei } = await fetchEvmChainMetricsFromOptions(options, metricConfig);
  const dailyFees = options.createBalances();
  dailyFees.addGasToken(totalFeesWei, METRIC.TRANSACTION_GAS_FEES);
  return { dailyFees };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  protocolType: ProtocolType.CHAIN,
  isExpensiveAdapter: true,
  chains: [CHAIN.ADI],
  start: "2025-11-25",
  skipBreakdownValidation: true, // gross fees only: the operator's Ethereum settlement costs are not netted out yet
  fetch,
  methodology: {
    Fees: "Gas paid in ADI by users on ADI Chain, including gas charged for reverted transactions.",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.TRANSACTION_GAS_FEES]: "Gas used times effective gas price, summed over every transaction receipt.",
    },
  },
};

export default adapter;
