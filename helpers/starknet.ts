import { FetchOptions } from "../adapters/types";
import { httpPost } from "../utils/fetchURL";
import { getEnv } from "./env";

export type StarknetEvent = {
  from_address: string;
  transaction_hash: string;
  block_number: number;
  keys: string[];
  data: string[];
};

export const STARKNET_TRANSFER_SELECTOR = "0x99cd8bde557814842a3121e8ddfd433a539b8c9f14bf31ebf108d12e6196e9";

export async function starknetCall(method: string, params: unknown[]) {
  const payload = { jsonrpc: "2.0", id: 1, method, params };
  const endpoints = [getEnv("STARKNET_RPC"), "https://starknet-rpc.publicnode.com"];
  let lastError: unknown;
  for (const endpoint of endpoints) {
    try {
      const response = await httpPost(endpoint, payload);
      if (response.error) throw new Error(JSON.stringify(response.error));
      return response.result;
    } catch (error) { lastError = error; }
  }
  throw new Error(`Starknet ${method} failed: ${lastError}`);
}

const blockTimestamps = new Map<number, number>();
async function blockTimestamp(height: number) {
  if (!blockTimestamps.has(height)) {
    const block = await starknetCall("starknet_getBlockWithTxHashes", [{ block_number: height }]);
    blockTimestamps.set(height, block.timestamp);
  }
  return blockTimestamps.get(height)!;
}

// Starknet has no timestamp-to-block RPC and the sdk block helper excludes it, so binary search.
export async function blockAtOrAfter(timestamp: number, low = 0) {
  let high = Number(await starknetCall("starknet_blockNumber", [])) + 1;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (await blockTimestamp(mid) < timestamp) low = mid + 1;
    else high = mid;
  }
  return low;
}

export async function getStarknetBlockRange(options: FetchOptions) {
  const fromBlock = await blockAtOrAfter(options.fromTimestamp);
  // endTimestamp, not toTimestamp: that is the last second of the window and its blocks would be skipped
  const toBlock = await blockAtOrAfter(options.endTimestamp, fromBlock) - 1;
  return { fromBlock, toBlock };
}

export async function getStarknetEvents({ fromBlock, toBlock, keys, address }: {
  fromBlock: number; toBlock: number; keys: string[][]; address?: string;
}) {
  const events: StarknetEvent[] = [];
  for (let from = fromBlock; from <= toBlock; from += 5000) {
    let continuation_token: string | undefined;
    do {
      const filter = {
        from_block: { block_number: from },
        to_block: { block_number: Math.min(from + 4999, toBlock) },
        ...(address ? { address } : {}),
        keys,
        chunk_size: 1000,
        ...(continuation_token ? { continuation_token } : {}),
      };
      const result = await starknetCall("starknet_getEvents", [filter]);
      events.push(...result.events);
      continuation_token = result.continuation_token;
    } while (continuation_token);
  }
  return events;
}
