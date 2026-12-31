import { PromisePool } from "@supercharge/promise-pool";
import { FetchOptions, ProtocolType, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { createUrlRpcSenders, fetchEvmChainMetrics } from "../helpers/evmChainFees";
import { METRIC } from "../helpers/metrics";
import { postURL } from "../utils/fetchURL";

// Fee routing (https://github.com/galacticcouncil/hydration-node/tree/master/runtime/hydradx/src): system.rs deposits the whole
// extrinsic fee, tip included, into the treasury, and evm/evm_fee.rs does the same with EVM gas (priced in WETH). Nothing is burned.
// Not counted: gas of substrate-signed EVM.call extrinsics, which has no Ethereum receipt.
const ARCHIVE_RPCS = ["https://rpc.hydradx.cloud", "https://hydration-rpc.n.dwellir.com"];
const HDX_DECIMALS = 12;
const BATCH_SIZE = 50;
const BATCH_CONCURRENCY = 4;

// twox128("Timestamp") ++ twox128("Now")
const TIMESTAMP_NOW_KEY = "0xf0c365c3cf59d671eb72da0e7a4113c49f1f0515f462cdcf84e0f1d6045dfcbb";
// twox128("System") ++ twox128("Events")
const SYSTEM_EVENTS_KEY = "0x26aa394eea5630e07c48ae0c9558cef780d41e5e16056765bc8461851072c9d7";

// SCALE bytes of TransactionPayment.TransactionFeePaid { who, actualFee, tip } (pallet 9, event 0), up to the System event
// (pallet 1, success or failed) that closes the same extrinsic. actualFee includes the tip, both are u128 in HDX.
const FEE_PAID_EVENT = /\x00([^]{2}\x00\x00)\x09\x00[^]{32}([^]{8})\x00{8}([^]{8})\x00{8}\x00\x00\1\x01[\x00\x01]/g;

async function rpcBatch(method: string, paramsList: any[][]): Promise<any[]> {
  const requests = paramsList.map((params, id) => ({ jsonrpc: "2.0", id, method, params }));
  let lastError: any;
  for (const rpc of ARCHIVE_RPCS) {
    try {
      const responses = await postURL(rpc, requests, 1);
      const results = new Array(requests.length).fill(null);
      for (const { id, result } of responses) results[id] = result;
      if (results.some((result) => !result)) throw new Error(`hydration rpc ${method}: incomplete batch from ${rpc}`);
      return results;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

async function getStorageAtBlocks(key: string, blocks: number[]): Promise<Buffer[]> {
  const hashes = await rpcBatch("chain_getBlockHash", blocks.map((block) => [block]));
  const values = await rpcBatch("state_getStorage", hashes.map((hash) => [key, hash]));
  return values.map((value) => Buffer.from(value.slice(2), "hex"));
}

async function getBlockTimestamps(blocks: number[]): Promise<number[]> {
  const values = await getStorageAtBlocks(TIMESTAMP_NOW_KEY, blocks);
  return values.map((value) => Number(value.readBigUInt64LE(0)) / 1000);
}

async function getFinalizedBlock(): Promise<number> {
  const [hash] = await rpcBatch("chain_getFinalizedHead", [[]]);
  const [header] = await rpcBatch("chain_getHeader", [[hash]]);
  return Number(header.number);
}

// each round reads up to BATCH_SIZE evenly spaced blocks and keeps the gap that contains the timestamp
async function firstBlockAtOrAfter(timestamp: number, finalizedBlock: number): Promise<number> {
  let low = 1;
  let high = finalizedBlock;
  while (high - low > 1) {
    const step = Math.ceil((high - low) / BATCH_SIZE);
    const blocks: number[] = [];
    for (let block = low + step; block < high; block += step) blocks.push(block);
    const timestamps = await getBlockTimestamps(blocks);
    const index = timestamps.findIndex((blockTimestamp) => blockTimestamp >= timestamp);
    if (index !== -1) high = blocks[index];
    if (index !== 0) low = blocks[index === -1 ? blocks.length - 1 : index - 1];
  }
  return high;
}

async function getExtrinsicFees(fromBlock: number, toBlock: number) {
  const batches: number[][] = [];
  for (let start = fromBlock; start <= toBlock; start += BATCH_SIZE)
    batches.push(Array.from({ length: Math.min(BATCH_SIZE, toBlock - start + 1) }, (_, i) => start + i));

  let feesWithTips = 0n;
  let tips = 0n;
  await PromisePool.withConcurrency(BATCH_CONCURRENCY)
    .for(batches)
    .handleError(async (error) => { throw error; })
    .process(async (blocks) => {
      for (const events of await getStorageAtBlocks(SYSTEM_EVENTS_KEY, blocks)) {
        for (const [, , actualFee, tip] of events.toString("latin1").matchAll(FEE_PAID_EVENT)) {
          feesWithTips += Buffer.from(actualFee, "latin1").readBigUInt64LE(0);
          tips += Buffer.from(tip, "latin1").readBigUInt64LE(0);
        }
      }
    });
  return { feesWithTips, tips };
}

const fetch = async (options: FetchOptions) => {
  const finalizedBlock = await getFinalizedBlock();
  const [finalizedTimestamp] = await getBlockTimestamps([finalizedBlock]);
  if (finalizedTimestamp < options.endTimestamp) throw new Error(`hydration: finalized block ${finalizedBlock} is before the window end`);

  const [fromBlock, nextWindowBlock] = await Promise.all(
    [options.startTimestamp, options.endTimestamp].map((timestamp) => firstBlockAtOrAfter(timestamp, finalizedBlock)),
  );
  const toBlock = nextWindowBlock - 1;

  const { feesWithTips, tips } = await getExtrinsicFees(fromBlock, toBlock);
  const { totalFeesWei: evmGas } = await fetchEvmChainMetrics({
    chain: options.chain,
    fromBlock,
    toBlock,
    blockChunkSize: BATCH_SIZE,
    rpcSenders: createUrlRpcSenders(ARCHIVE_RPCS),
  });

  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const transactionFees = Number(feesWithTips - tips) / 10 ** HDX_DECIMALS;
  const transactionTips = Number(tips) / 10 ** HDX_DECIMALS;
  const evmFees = Number(evmGas) / 1e18;

  dailyFees.addCGToken("hydradx", transactionFees, METRIC.TRANSACTION_GAS_FEES);
  dailyFees.addCGToken("hydradx", transactionTips, METRIC.TRANSACTION_PRIORITY_FEES);
  dailyFees.addCGToken("ethereum", evmFees, "EVM Transaction Gas Fees");
  dailyRevenue.addCGToken("hydradx", transactionFees, "Transaction Gas Fees To Treasury");
  dailyRevenue.addCGToken("hydradx", transactionTips, "Transaction Priority Fees To Treasury");
  dailyRevenue.addCGToken("ethereum", evmFees, "EVM Transaction Gas Fees To Treasury");

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
  };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.HYDRADX],
  start: "2023-01-27", // HDX has no price on coins.llama.fi before this date
  protocolType: ProtocolType.CHAIN,
  methodology: {
    Fees: "Transaction fees and tips paid by users of the Hydration network, for both Substrate extrinsics and EVM transactions. Excludes the EVM gas of Substrate-signed EVM.call extrinsics.",
    Revenue: "All transaction fees and tips paid by users, which the Hydration runtime deposits into its treasury; nothing is burned.",
    ProtocolRevenue: "All transaction fees and tips paid by users, sent to the Hydration treasury account.",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.TRANSACTION_GAS_FEES]: "Base, weight and length fees of signed Substrate extrinsics, valued in HDX (fees paid in other assets are converted by the runtime).",
      [METRIC.TRANSACTION_PRIORITY_FEES]: "Tips added to signed Substrate extrinsics for priority.",
      "EVM Transaction Gas Fees": "Gas paid by Ethereum transactions on the Hydration EVM, valued in WETH.",
    },
    Revenue: {
      "Transaction Gas Fees To Treasury": "Base, weight and length fees of signed Substrate extrinsics, deposited into the treasury.",
      "Transaction Priority Fees To Treasury": "Tips on signed Substrate extrinsics, deposited into the treasury.",
      "EVM Transaction Gas Fees To Treasury": "Gas paid by Ethereum transactions, deposited into the treasury.",
    },
    ProtocolRevenue: {
      "Transaction Gas Fees To Treasury": "Base, weight and length fees of signed Substrate extrinsics, deposited into the treasury.",
      "Transaction Priority Fees To Treasury": "Tips on signed Substrate extrinsics, deposited into the treasury.",
      "EVM Transaction Gas Fees To Treasury": "Gas paid by Ethereum transactions, deposited into the treasury.",
    },
  },
};

export default adapter;
