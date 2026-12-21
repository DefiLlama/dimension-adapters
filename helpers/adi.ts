import { getProvider } from "@defillama/sdk";
import { CHAIN } from "./chains";
import { fetchEvmChainMetrics, getReceiptMetrics } from "./evmChainFees";

// https://explorer.adifoundation.ai/block/1
export const ADI_START = "2025-11-25";

// adjacent hours share a boundary and most of the search path
const timestamps = new Map<number, Promise<number>>();

function timestamp(height: number) {
  const cached = timestamps.get(height);
  if (cached) return cached;
  if (timestamps.size >= 1024) timestamps.clear();
  const lookup = getProvider(CHAIN.ADI).getBlock(height).then(block => {
    if (!block) throw new Error(`adi: missing block ${height}`);
    return block.timestamp;
  }).catch(error => {
    timestamps.delete(height);
    throw error;
  });
  timestamps.set(height, lookup);
  return lookup;
}

// early blocks can be hours apart and the sdk lookup starts at block 100.
// search in powers of two so a moving head doesn't shift the cached midpoints.
export async function firstBlockAtOrAfter(target: number, head: number, getTime = timestamp) {
  let before = 0;
  for (let step = 2 ** Math.floor(Math.log2(head)); step >= 1; step /= 2) {
    const height = before + step;
    if (height < head && await getTime(height) < target) before = height;
  }
  return before + 1;
}

export async function getAdiMetrics(start: number, end: number) {
  const head = await getProvider(CHAIN.ADI).getBlock("latest");
  if (!head || head.timestamp < end) throw new Error("adi: rpc has not reached the end of the window");
  const fromBlock = await firstBlockAtOrAfter(start, head.number);
  const afterLast = await firstBlockAtOrAfter(end, head.number);
  if (fromBlock === afterLast) return getReceiptMetrics([]);
  return fetchEvmChainMetrics({ chain: CHAIN.ADI, fromBlock, toBlock: afterLast - 1, batchConcurrency: 1 });
}
