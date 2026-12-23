import { FetchOptions, ProtocolType, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { createUrlRpcSenders, fetchEvmChainMetricsFromOptions } from "../helpers/evmChainFees";
import { METRIC } from "../helpers/metrics";

// apechain.calderaexplorer.xyz is no longer a Blockscout instance (totalfees answers "Unsupported module/action"), so
// gas fees are summed from RPC receipts. The chain makes about 4,100 blocks an hour, read 100 blocks per JSON-RPC batch.
const config = {
  chain: CHAIN.APECHAIN,
  blockChunkSize: 100,
  rpcSenders: createUrlRpcSenders(["https://rpc.apechain.com", "https://apechain.calderachain.xyz/http"]), // thirdweb caps keyless batches at 25 calls
};

const fetch = async (options: FetchOptions) => {
  const { totalFeesWei } = await fetchEvmChainMetricsFromOptions(options, config);
  const dailyFees = options.createBalances();
  // fees only, as the explorer adapter reported: the split between the chain and its Arbitrum posting costs is not derived here
  dailyFees.addCGToken("apecoin", Number(totalFeesWei) / 1e18, METRIC.TRANSACTION_GAS_FEES);
  return { dailyFees };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.APECHAIN],
  start: "2024-08-28",
  protocolType: ProtocolType.CHAIN,
  methodology: {
    Fees: "Transaction gas fees paid by ApeChain users, in APE: gas used multiplied by the effective gas price, summed over every transaction receipt in the window.",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.TRANSACTION_GAS_FEES]: "Sum of gasUsed multiplied by effectiveGasPrice across all ApeChain transaction receipts in the window.",
    },
  },
};

export default adapter;
