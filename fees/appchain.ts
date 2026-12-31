import { getProvider } from "@defillama/sdk";
import { FetchOptions, ProtocolType, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { fetchEvmChainMetrics } from "../helpers/evmChainFees";
import { METRIC } from "../helpers/metrics";

const provider = getProvider(CHAIN.APPCHAIN);
const blockTimestamps: Record<number, Promise<number>> = {};

// hourly windows search the same blocks, and the RPC limits bandwidth
const getBlockTimestamp = (block: number) => {
  blockTimestamps[block] ??= provider.getBlock(block)
    .then((header) => header!.timestamp)
    .catch((error) => {
      delete blockTimestamps[block];
      throw error;
    });
  return blockTimestamps[block];
};

// blocks can be a day apart, and options.getFromBlock/getToBlock reject a block more than 1 hour from the window edge
const getLastBlockBefore = async (timestamp: number, latestBlock: number) => {
  let low = 1;
  let high = latestBlock;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (await getBlockTimestamp(middle) < timestamp) low = middle;
    else high = middle - 1;
  }
  return low;
};

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const latestBlock = await provider.getBlockNumber();
  const previousBlock = await getLastBlockBefore(options.startTimestamp, latestBlock);
  const toBlock = await getLastBlockBefore(options.endTimestamp, latestBlock);
  if (previousBlock === toBlock) return { dailyFees };

  const { totalFeesWei } = await fetchEvmChainMetrics({
    chain: options.chain,
    fromBlock: previousBlock + 1,
    toBlock,
    blockChunkSize: 10, // rpc.appchain.xyz rejects batches of 25
  });
  dailyFees.addCGToken("ethereum", Number(totalFeesWei) / 1e18, METRIC.TRANSACTION_GAS_FEES);
  return { dailyFees };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.APPCHAIN],
  start: "2024-11-08",
  protocolType: ProtocolType.CHAIN,
  skipBreakdownValidation: true, // fees only, the split of gas fees is not published
  methodology: {
    Fees: "Transaction gas fees paid by AppChain users, in ETH.",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.TRANSACTION_GAS_FEES]: "Gas used multiplied by the effective gas price, summed over every transaction receipt.",
    },
  },
};

export default adapter;
