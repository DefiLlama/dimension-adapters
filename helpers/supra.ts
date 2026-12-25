import { FetchOptions } from "../adapters/types";
import { httpGet } from "../utils/fetchURL";

// Keeps about 3 months of history; older blocks fail with a 410
const RPC = "https://rpc-mainnet.supra.com";
const EVENTS_PAGE_SIZE = 100; // RPC maximum

interface Block {
  height: number;
  timestamp: number;
}

const getBlock = async (path: string): Promise<Block> => {
  const { header } = await httpGet(`${RPC}/rpc/${path}`);
  return {
    height: Number(header.height),
    timestamp: Number(header.timestamp.microseconds_since_unix_epoch) / 1e6,
  };
}

const getBlockByHeight = (height: number) => getBlock(`v1/block/height/${height}`);

const getFirstBlockAt = async (timestamp: number, latest: Block): Promise<number> => {
  if (timestamp > latest.timestamp) return latest.height + 1;

  let high = latest;
  let low = latest;
  // Supra makes about one block per second
  while (low.timestamp >= timestamp) {
    low = await getBlockByHeight(low.height - Math.ceil(low.timestamp - timestamp) - 60);
  }

  while (high.height - low.height > 1) {
    const range = high.height - low.height;
    const share = range > 64 ? (timestamp - low.timestamp) / (high.timestamp - low.timestamp) : 0.5;
    const offset = Math.min(Math.max(Math.round(range * share), 1), range - 1);
    const middle = await getBlockByHeight(low.height + offset);
    if (middle.timestamp < timestamp) low = middle;
    else high = middle;
  }
  return high.height;
}

export const getSupraEvents = async (options: FetchOptions, eventType: string): Promise<any[]> => {
  const latest = await getBlock("v3/block");
  const fromBlock = await getFirstBlockAt(options.startTimestamp, latest);
  const toBlock = await getFirstBlockAt(options.endTimestamp, latest);
  if (fromBlock >= toBlock) return [];

  const events: any[] = [];
  let cursor = "";
  do {
    const url = `${RPC}/rpc/v3/events/${eventType}?start_height=${fromBlock}&end_height=${toBlock}&limit=${EVENTS_PAGE_SIZE}${cursor && `&start=${cursor}`}`;
    const response = await httpGet(url, undefined, { withMetadata: true });
    const page = response.data.data;
    events.push(...page.map(({ event }: any) => event.data));
    cursor = page.length ? response.headers["x-supra-cursor"] : "";
  } while (cursor);
  return events;
}
