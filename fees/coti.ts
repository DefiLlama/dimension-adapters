import { FetchOptions, ProtocolType, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { EVM_CHAIN_METRIC_CONFIGS, fetchEvmChainMetricsFromOptions } from "../helpers/evmChainFees";
import { METRIC } from "../helpers/metrics";

const fetch = async (options: FetchOptions) => {
  const { totalFeesWei } = await fetchEvmChainMetricsFromOptions(options, EVM_CHAIN_METRIC_CONFIGS.coti);
  const dailyFees = options.createBalances();
  dailyFees.addGasToken(totalFeesWei, METRIC.TRANSACTION_GAS_FEES);
  return { dailyFees };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.COTI],
  start: "2025-03-23",
  protocolType: ProtocolType.CHAIN,
  skipBreakdownValidation: true, // fees only: blocks carry a zero miner address, so the fee recipient is not known
  methodology: {
    Fees: "Transaction gas fees paid by COTI users, in COTI.",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.TRANSACTION_GAS_FEES]: "Gas used multiplied by the effective gas price, summed over every transaction receipt.",
    },
  },
};

export default adapter;
