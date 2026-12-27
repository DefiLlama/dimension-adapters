import { FetchOptions, ProtocolType, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { createUrlRpcSenders, fetchEvmChainMetricsFromOptions } from "../helpers/evmChainFees";
import { METRIC } from "../helpers/metrics";

// the explorer's daily fee endpoint returns 403
const config = {
  chain: CHAIN.KCC,
  blockChunkSize: 100,
  rpcSenders: createUrlRpcSenders(["https://rpc-mainnet.kcc.network", "https://kcc-rpc.com"]),
};

const fetch = async (options: FetchOptions) => {
  const { totalFeesWei } = await fetchEvmChainMetricsFromOptions(options, config);
  const dailyFees = options.createBalances();
  dailyFees.addCGToken("kucoin-shares", Number(totalFeesWei) / 1e18, METRIC.TRANSACTION_GAS_FEES);
  return { dailyFees };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.KCC],
  start: "2022-06-05",
  protocolType: ProtocolType.CHAIN,
  skipBreakdownValidation: true,
  methodology: {
    Fees: "Gas fees paid by KCC users in KCS.",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.TRANSACTION_GAS_FEES]: "Gas used multiplied by the effective gas price for each transaction, including failed transactions.",
    },
  },
};

export default adapter;
