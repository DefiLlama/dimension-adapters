import { FetchOptions } from "../adapters/types";
import { CHAIN } from "./chains";
import fetchURL from "../utils/fetchURL";

const API = "https://rebates.ophis.fi/defillama";
export const OPHIS_START = "2026-05-14";

// Canonical reporting-chain list and IDs:
// https://github.com/ophis-fi/ophis/blob/main/apps/rebate-indexer/src/scan/chains.ts
export const ophisChainConfig: Record<string, { id: number; start: string }> = {
  [CHAIN.ETHEREUM]: { id: 1, start: OPHIS_START },
  [CHAIN.OPTIMISM]: { id: 10, start: OPHIS_START },
  [CHAIN.BSC]: { id: 56, start: OPHIS_START },
  [CHAIN.XDAI]: { id: 100, start: OPHIS_START },
  // Temporarily excluded while its sovereign source/audits are unavailable; restore after recovery.
  // [CHAIN.UNICHAIN]: { id: 130, start: OPHIS_START },
  [CHAIN.POLYGON]: { id: 137, start: OPHIS_START },
  [CHAIN.ROBINHOOD]: { id: 4663, start: OPHIS_START },
  [CHAIN.ARC]: { id: 5042, start: "2026-09-24" },
  // First mainnet program transaction: https://explorer.solana.com/tx/2D77TXmCUc6RgPLeUVaWvzDHpL9fj1bT1UosZfUycJLErUVfyCU5QSWPhg7NPQajDAxZcJdDkhYSyGY2RmPH8qwn
  [CHAIN.SOLANA]: { id: -1, start: "2026-11-23" },
  [CHAIN.BASE]: { id: 8453, start: OPHIS_START },
  [CHAIN.PLASMA]: { id: 9745, start: OPHIS_START },
  [CHAIN.ARBITRUM]: { id: 42161, start: OPHIS_START },
  [CHAIN.AVAX]: { id: 43114, start: OPHIS_START },
  [CHAIN.INK]: { id: 57073, start: OPHIS_START },
  [CHAIN.LINEA]: { id: 59144, start: OPHIS_START },
};

export interface OphisChainDay {
  chainId: number;
  volumeUsd: number;
  feesUsd: number | null;
  revenueUsd: number | null;
  supplySideRevenueUsd: number;
  trades: number;
  transactions: number;
  users: number;
}

export type OphisProtocolDay = Omit<OphisChainDay, "chainId">;

interface OphisDayResponse {
  ok: true;
  date: string;
  chainIds: number[];
  totals: OphisProtocolDay;
  chains: OphisChainDay[];
}

const responseCache = new Map<string, { response: Promise<OphisDayResponse>; expiresAt: number }>();
const supportedChainIds = new Set(Object.values(ophisChainConfig).map(({ id }) => id));

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const isNonNegativeFinite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

const isNonNegativeInteger = (value: unknown): value is number =>
  isNonNegativeFinite(value) && Number.isInteger(value);

const validateMetrics = (value: unknown, date: string, includesSolana: boolean): OphisProtocolDay => {
  if (!isRecord(value) || !isNonNegativeFinite(value.volumeUsd) || !isNonNegativeFinite(value.supplySideRevenueUsd))
    throw new Error(`ophis: invalid USD values for ${date}`);
  for (const field of ["trades", "transactions", "users"] as const)
    if (!isNonNegativeInteger(value[field])) throw new Error(`ophis: invalid ${field} for ${date}`);
  const row = value as unknown as OphisProtocolDay;
  if (row.transactions > row.trades || row.users > row.trades)
    throw new Error(`ophis: inconsistent activity counts for ${date}`);
  // A finalized, priced Solana fill can still be awaiting historical fee attribution.
  if (includesSolana && row.trades > 0 && row.feesUsd === null && row.revenueUsd === null) return row;
  if (row.feesUsd === null || row.revenueUsd === null || !isNonNegativeFinite(row.feesUsd) || !isNonNegativeFinite(row.revenueUsd))
    throw new Error(`ophis: invalid fees for ${date}`);
  const tolerance = Math.max(1e-9, row.feesUsd * 1e-12);
  if (Math.abs(row.feesUsd - row.revenueUsd - row.supplySideRevenueUsd) > tolerance)
    throw new Error(`ophis: unbalanced fee split for ${date}`);
  return row;
};

const validateChainDay = (value: unknown, date: string): OphisChainDay => {
  if (!isRecord(value) || typeof value.chainId !== "number" || !supportedChainIds.has(value.chainId))
    throw new Error(`ophis: invalid chain row for ${date}`);
  const isSolana = value.chainId === ophisChainConfig[CHAIN.SOLANA].id;
  validateMetrics(value, date, isSolana);
  if (isSolana && value.supplySideRevenueUsd !== 0)
    throw new Error(`ophis: unexpected hosted-chain share on Solana for ${date}`);
  return value as unknown as OphisChainDay;
};

const fetchOphisDay = (date: string, chainIds: number[]): Promise<OphisDayResponse> => {
  const cacheKey = `${date}:${chainIds.join(",")}`;
  const cached = responseCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.response;

  const pending = (async () => {
    // Chain-scoped completion lets healthy chains report during another chain's outage.
    const response: unknown = await fetchURL(`${API}?date=${encodeURIComponent(date)}&chainIds=${chainIds.join(",")}`);
    if (!isRecord(response) || response.ok !== true || response.date !== date || !Array.isArray(response.chains))
      throw new Error(`ophis: incomplete reporting response for ${date}`);
    if (!Array.isArray(response.chainIds) || response.chainIds.length !== chainIds.length
      || !chainIds.every((id, index) => response.chainIds[index] === id))
      throw new Error(`ophis: incorrect reporting scope for ${date}`);

    const totals = validateMetrics(response.totals, date, chainIds.includes(ophisChainConfig[CHAIN.SOLANA].id));
    const chains = response.chains.map((row) => validateChainDay(row, date));
    const returnedChainIds = new Set<number>();
    for (const row of chains) {
      if (!chainIds.includes(row.chainId))
        throw new Error(`ophis: unexpected chain ${row.chainId} for requested scope on ${date}`);
      if (returnedChainIds.has(row.chainId))
        throw new Error(`ophis: duplicate chain ${row.chainId} returned for ${date}`);
      returnedChainIds.add(row.chainId);
    }

    const additiveUsdFields = ["volumeUsd", "feesUsd", "revenueUsd", "supplySideRevenueUsd"] as const;
    for (const field of additiveUsdFields) {
      const total = totals[field];
      if (chains.some(row => row[field] === null)) {
        if (total !== null) throw new Error(`ophis: incomplete protocol ${field} for ${date}`);
        continue;
      }
      const chainSum = chains.reduce((sum, row) => sum + row[field]!, 0);
      if (total === null || Math.abs(total - chainSum) > Math.max(1e-9, Math.abs(total) * 1e-12))
        throw new Error(`ophis: protocol ${field} does not match chain sum for ${date}`);
    }
    for (const field of ["trades", "transactions"] as const) {
      const chainSum = chains.reduce((sum, row) => sum + row[field], 0);
      if (totals[field] !== chainSum)
        throw new Error(`ophis: protocol ${field} does not match chain sum for ${date}`);
    }
    const maxChainUsers = chains.reduce((max, row) => Math.max(max, row.users), 0);
    const summedChainUsers = chains.reduce((sum, row) => sum + row.users, 0);
    if (totals.users < maxChainUsers || totals.users > summedChainUsers)
      throw new Error(`ophis: invalid cross-chain user total for ${date}`);

    return { ok: true as const, date, chainIds, totals, chains };
  })();

  // Match the API's five-minute cache lifetime so repairs are picked up.
  responseCache.set(cacheKey, { response: pending, expiresAt: Date.now() + 300_000 });
  pending.catch(() => {
    if (responseCache.get(cacheKey)?.response === pending) responseCache.delete(cacheKey);
  });
  return pending;
};

/**
 * Fetches and validates Ophis reporting data for one day and chain.
 * `options.chain` must be one of the keys in {@link ophisChainConfig}.
 *
 * @returns The validated chain row, or `undefined` when a valid response has no
 * activity row for the requested chain.
 * @throws If the chain is unsupported or the API response is stale, malformed,
 * duplicated, incomplete, or internally inconsistent.
 */
export const fetchOphisChainDay = async (options: FetchOptions): Promise<OphisChainDay | undefined> => {
  const config = ophisChainConfig[options.chain];
  if (!config) throw new Error(`ophis: unsupported DefiLlama chain ${options.chain}`);
  const response = await fetchOphisDay(options.dateString, [config.id]);
  return response.chains.find(({ chainId }) => chainId === config.id);
};

/** Fetches totals over configured reporting chains, with cross-chain user deduplication. */
export const fetchOphisProtocolDay = async (options: FetchOptions): Promise<OphisProtocolDay> =>
  (await fetchOphisDay(options.dateString, Object.values(ophisChainConfig)
    .filter(({ start }) => start <= options.dateString).map(({ id }) => id))).totals;
