import { FetchOptions, ProtocolType, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { createUrlRpcSenders, fetchEvmChainMetrics } from "../helpers/evmChainFees";
import { METRIC } from "../helpers/metrics";
import { httpPost } from "../utils/fetchURL";

const RPC_URL = "https://rpc-dchain.deri.io";
const HEADERS_PER_REQUEST = 500; // the RPC limits HTTP requests, a batch counts as one

const rpcSenders = createUrlRpcSenders([RPC_URL]);

const getBlockTimestamps = async (blocks: number[]): Promise<number[]> => {
  const responses = await httpPost(RPC_URL, blocks.map((block) => ({
    jsonrpc: "2.0", id: block, method: "eth_getBlockByNumber", params: [`0x${block.toString(16)}`, false],
  })));
  return responses.map(({ result }: any) => Number(result.timestamp));
};

// blocks can be hours apart, and options.getFromBlock/getToBlock reject a block more than 1 hour from the window edge
const getLastBlockBefore = async (timestamp: number, latestBlock: number) => {
  let low = 1;
  let high = latestBlock;
  while (low < high) {
    const step = Math.ceil((high - low) / HEADERS_PER_REQUEST);
    const blocks: number[] = [];
    for (let block = low + step; block <= high; block += step) blocks.push(block);
    const blocksBefore = (await getBlockTimestamps(blocks)).filter((blockTimestamp) => blockTimestamp < timestamp).length;
    low += blocksBefore * step;
    high = Math.min(high, low + step - 1);
  }
  return low;
};

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const latestBlock = Number(await rpcSenders[0].send("eth_blockNumber", []));
  const previousBlock = await getLastBlockBefore(options.startTimestamp, latestBlock);
  const toBlock = await getLastBlockBefore(options.endTimestamp, latestBlock);
  if (previousBlock === toBlock) return { dailyFees };

  const { totalFeesWei } = await fetchEvmChainMetrics({
    chain: options.chain,
    fromBlock: previousBlock + 1,
    toBlock,
    blockChunkSize: 100,
    rpcSenders,
  });
  dailyFees.addCGToken("ethereum", Number(totalFeesWei) / 1e18, METRIC.TRANSACTION_GAS_FEES);
  return { dailyFees };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.DERI_CHAIN],
  start: "2023-11-19",
  protocolType: ProtocolType.CHAIN,
  skipBreakdownValidation: true, // fees only, the split of gas fees is not published
  methodology: {
    Fees: "Transaction gas fees paid by Deri Chain users, in ETH.",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.TRANSACTION_GAS_FEES]: "Gas used multiplied by the effective gas price, summed over every transaction receipt.",
    },
  },
};

export default adapter;
