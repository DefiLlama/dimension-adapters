import { FetchOptions } from "../adapters/types";
import { fetchURLAutoHandleRateLimit } from "../utils/fetchURL";

const API_URL = "https://api.multiversx.com";
const PAGE_SIZE = 1000;

// The API filters by millisecond, so `before` must be the exclusive window end or the last second is lost.
async function getRowsInWindow(path: string, params: Record<string, string>, options: FetchOptions): Promise<any[]> {
  const rows: any[] = [];
  while (true) {
    const query = new URLSearchParams({
      ...params,
      after: String(options.startTimestamp),
      before: String(options.endTimestamp),
      from: String(rows.length),
      size: String(PAGE_SIZE),
    });
    const page: any[] = await fetchURLAutoHandleRateLimit(`${API_URL}${path}?${query}`);
    rows.push(...page);
    if (page.length < PAGE_SIZE) return rows;
  }
}

export const getMultiversxEvents = (address: string, identifier: string, options: FetchOptions) =>
  getRowsInWindow("/events", { address, identifier }, options);

export const getMultiversxTransfers = (sender: string, receiver: string, options: FetchOptions) =>
  getRowsInWindow(`/accounts/${receiver}/transfers`, { sender, status: "success" }, options);
