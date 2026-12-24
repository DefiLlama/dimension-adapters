import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "./chains";

const API_BASE = "https://api.xoxno.com";
const HEADERS = { "User-Agent": "dune-analytics" };
const REQUEST_TIMEOUT_MS = 30_000;

// XOXNO names MultiversX "MVX"; DefiLlama lists it under its legacy key.
const API_CHAINS: Record<string, string> = {
  [CHAIN.ELROND]: "MVX",
  [CHAIN.STELLAR]: "STELLAR",
};

export async function fetchXoxnoExport(path: string): Promise<any> {
  const response = await fetch(`${API_BASE}${path}`, {
    headers: HEADERS,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`XOXNO export ${path} failed: ${response.status}`);
  }
  return response.json();
}

// The exports always send finite numbers. Anything else means the data is
// unavailable: throw rather than record a false value.
export function xoxnoNumber(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new Error(`XOXNO export returned an invalid number: ${value}`);
  }
  return value;
}

// Sums of [from, to). endTimestamp is the exclusive end, so consecutive hourly
// windows tile the day exactly.
export const fetchXoxnoTotals = (path: string, options: FetchOptions) =>
  fetchXoxnoExport(
    `${path}?from=${options.startTimestamp}&to=${options.endTimestamp}`,
  );

type XoxnoProduct = "marketplace" | "liquidStaking" | "swap";

async function fetchProductUsers(product: XoxnoProduct, options: FetchOptions) {
  const next = new Date((options.startOfDay + 86400) * 1000)
    .toISOString()
    .slice(0, 10);
  const { products } = await fetchXoxnoExport(
    `/integrations/users?startTime=${options.dateString}&endTime=${next}`,
  );
  if (!Array.isArray(products)) {
    throw new Error("XOXNO users export returned no products");
  }
  // A product with no activity that day may have no row.
  return (
    products.find(
      (row) =>
        row.product === product && row.chain === API_CHAINS[options.chain],
    ) ?? { activeUsers: 0, newUsers: 0, transactions: 0 }
  );
}

// The export counts distinct wallets per UTC day, so it is a daily (v1) source.
const usersAdapter = (
  chainConfig: Record<string, { start: string }>,
  fetch: (options: FetchOptions) => Promise<any>,
  methodology: Record<string, string>,
): SimpleAdapter => ({ version: 1, fetch, adapter: chainConfig, methodology });

export const xoxnoActiveUsers = (
  product: XoxnoProduct,
  chainConfig: Record<string, { start: string }>,
  actions: string,
) =>
  usersAdapter(
    chainConfig,
    async (options) => {
      const row = await fetchProductUsers(product, options);
      return {
        dailyActiveUsers: xoxnoNumber(row.activeUsers),
        dailyTransactionsCount: xoxnoNumber(row.transactions),
      };
    },
    {
      ActiveUsers: `Distinct wallets that ${actions} during the day. Contracts are not counted.`,
      TransactionsCount: "Distinct transactions with one of those actions.",
    },
  );

export const xoxnoNewUsers = (
  product: XoxnoProduct,
  chainConfig: Record<string, { start: string }>,
  actions: string,
) =>
  usersAdapter(
    chainConfig,
    async (options) => {
      const row = await fetchProductUsers(product, options);
      return { dailyNewUsers: xoxnoNumber(row.newUsers) };
    },
    { NewUsers: `Wallets that ${actions} for the first time that day.` },
  );
