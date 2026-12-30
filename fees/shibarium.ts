import { FetchOptions, ProtocolType, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { fetchEvmChainMetricsFromOptions } from "../helpers/evmChainFees";
import { METRIC } from "../helpers/metrics";

const fetch = async (options: FetchOptions) => {
  const { totalFeesWei } = await fetchEvmChainMetricsFromOptions(options, {
    chain: CHAIN.SHIBARIUM,
    blockChunkSize: 100,
    feeHistoryScreenSize: 1024,
  });
  const dailyFees = options.createBalances();
  dailyFees.addCGToken("bone-shibaswap", Number(totalFeesWei) / 1e18, METRIC.TRANSACTION_GAS_FEES);
  return { dailyFees };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.SHIBARIUM],
  start: "2023-08-05",
  protocolType: ProtocolType.CHAIN,
  skipBreakdownValidation: true, // fees only: the split between burn and validators is not verified
  methodology: {
    Fees: "Transaction gas fees paid by Shibarium users, in BONE.",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.TRANSACTION_GAS_FEES]: "Gas used multiplied by the effective gas price, summed over every transaction receipt.",
    },
  },
};

export default adapter;
