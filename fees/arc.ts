import { FetchOptions, ProtocolType, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { createUrlRpcSenders, fetchEvmChainMetricsFromOptions } from "../helpers/evmChainFees";
import { METRIC } from "../helpers/metrics";

const metricConfig = {
  chain: CHAIN.ARC,
  // archive rpcs that return full block receipts. all three rate-limit or reject batches over 10 calls.
  // publicnode has no archive, and blockdaemon prunes history and returns null receipts for some blocks.
  rpcSenders: createUrlRpcSenders([
    "https://rpc.drpc.mainnet.arc.io",
    "https://rpc.quicknode.mainnet.arc.io",
    "https://rpc.mainnet.arc.io",
  ]),
  blockChunkSize: 10,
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
  chains: [CHAIN.ARC],
  start: "2026-05-16", // first full day: block 1 is at 2026-05-15 13:58 utc, and earlier hours have no block to look up
  skipBreakdownValidation: true, // gross fees only: the docs do not say where gas fees go
  fetch,
  methodology: {
    Fees: "Gas paid in USDC by users on Arc, including gas charged for reverted transactions.",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.TRANSACTION_GAS_FEES]: "Gas used times effective gas price, summed over every transaction receipt.",
    },
  },
};

export default adapter;
