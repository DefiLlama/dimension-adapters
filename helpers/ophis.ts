import { FetchOptions } from "../adapters/types";
import { CHAIN } from "./chains";
import { fetchOphisSolanaDay } from "./ophisSolana";
import fetchURL from "../utils/fetchURL";

const API = "https://rebates.ophis.fi/defillama";
export const OPHIS_START = "2026-05-14";

// These dates are absent from both per-chain metrics and the deduplicated total.
// Remove an exclusion and refill that day after source reconciliation. Other failures still throw.
export const OPHIS_COVERAGE = "Coverage includes Ethereum, Optimism, BSC, Gnosis, Polygon, Robinhood Chain, Arc, Solana, Base, Plasma, Arbitrum, Avalanche and Ink. UTC exceptions are Ink on 2026-08-01 and 2026-12-18, Robinhood Chain on 2026-12-15 and Optimism on 2026-12-16. Linea and Unichain are historical only.";

// Chain IDs: https://github.com/ophis-fi/ophis/blob/main/apps/rebate-indexer/src/scan/chains.ts
const ophisChainConfig: Record<string, { id: number; start: string; omit?: string[] }> = {
  [CHAIN.ETHEREUM]: { id: 1, start: OPHIS_START },
  [CHAIN.OPTIMISM]: { id: 10, start: OPHIS_START, omit: ["2026-12-16"] },
  [CHAIN.BSC]: { id: 56, start: OPHIS_START },
  [CHAIN.XDAI]: { id: 100, start: OPHIS_START },
  // Unichain retired. Preserve its published history.
  // [CHAIN.UNICHAIN]: { id: 130, start: OPHIS_START },
  [CHAIN.POLYGON]: { id: 137, start: OPHIS_START },
  [CHAIN.ROBINHOOD]: { id: 4663, start: OPHIS_START, omit: ["2026-12-15"] },
  [CHAIN.ARC]: { id: 5042, start: "2026-09-24" },
  // First mainnet program transaction: https://explorer.solana.com/tx/2D77TXmCUc6RgPLeUVaWvzDHpL9fj1bT1UosZfUycJLErUVfyCU5QSWPhg7NPQajDAxZcJdDkhYSyGY2RmPH8qwn
  [CHAIN.SOLANA]: { id: -1, start: "2026-11-23" },
  [CHAIN.BASE]: { id: 8453, start: OPHIS_START },
  [CHAIN.PLASMA]: { id: 9745, start: OPHIS_START },
  [CHAIN.ARBITRUM]: { id: 42161, start: OPHIS_START },
  [CHAIN.AVAX]: { id: 43114, start: OPHIS_START },
  [CHAIN.INK]: { id: 57073, start: OPHIS_START, omit: ["2026-08-01", "2026-12-18"] },
  // Linea ingestion remains incomplete.
  // [CHAIN.LINEA]: { id: 59144, start: OPHIS_START },
};

/** The runner adds fetch functions to each chain entry. Give every adapter its own entries. */
export const getOphisChainConfig = () =>
  Object.fromEntries(Object.entries(ophisChainConfig).map(([chain, { start }]) => [chain, { start }]));

export interface OphisChainDay {
  chainId: number;
  volumeUsd: number;
  feesUsd: number;
  revenueUsd: number;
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

const validateChainDay = (value: unknown, date: string): OphisChainDay => {
  if (!isRecord(value) || !isNonNegativeInteger(value.chainId))
    throw new Error(`ophis: invalid chain row for ${date}`);

  const usdFields = ["volumeUsd", "feesUsd", "revenueUsd", "supplySideRevenueUsd"] as const;
  const countFields = ["trades", "transactions", "users"] as const;
  for (const field of usdFields)
    if (!isNonNegativeFinite(value[field]))
      throw new Error(`ophis: invalid ${field} for chain ${value.chainId} on ${date}`);
  for (const field of countFields)
    if (!isNonNegativeInteger(value[field]))
      throw new Error(`ophis: invalid ${field} for chain ${value.chainId} on ${date}`);

  const row = value as unknown as OphisChainDay;
  if (row.transactions > row.trades || row.users > row.trades)
    throw new Error(`ophis: inconsistent activity counts for chain ${row.chainId} on ${date}`);

  // Accommodate only JSON floating-point rounding, not an accounting mismatch.
  const feeTolerance = Math.max(1e-9, row.feesUsd * 1e-12);
  if (Math.abs(row.feesUsd - row.revenueUsd - row.supplySideRevenueUsd) > feeTolerance)
    throw new Error(`ophis: unbalanced fee split for chain ${row.chainId} on ${date}`);

  return row;
};

const validateProtocolDay = (value: unknown, date: string): OphisProtocolDay => {
  if (!isRecord(value)) throw new Error(`ophis: invalid protocol totals for ${date}`);

  const usdFields = ["volumeUsd", "feesUsd", "revenueUsd", "supplySideRevenueUsd"] as const;
  const countFields = ["trades", "transactions", "users"] as const;
  for (const field of usdFields)
    if (!isNonNegativeFinite(value[field]))
      throw new Error(`ophis: invalid protocol ${field} for ${date}`);
  for (const field of countFields)
    if (!isNonNegativeInteger(value[field]))
      throw new Error(`ophis: invalid protocol ${field} for ${date}`);

  const totals = value as unknown as OphisProtocolDay;
  if (totals.transactions > totals.trades || totals.users > totals.trades)
    throw new Error(`ophis: inconsistent protocol activity counts for ${date}`);

  const feeTolerance = Math.max(1e-9, totals.feesUsd * 1e-12);
  if (Math.abs(totals.feesUsd - totals.revenueUsd - totals.supplySideRevenueUsd) > feeTolerance)
    throw new Error(`ophis: unbalanced protocol fee split for ${date}`);

  return totals;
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
    const returnedScope = response.chainIds;
    if (!Array.isArray(returnedScope) || returnedScope.length !== chainIds.length
      || !chainIds.every((id, index) => returnedScope[index] === id))
      throw new Error(`ophis: incorrect reporting scope for ${date}`);

    const totals = validateProtocolDay(response.totals, date);
    const chains = response.chains.map((row) => validateChainDay(row, date));
    const returnedChainIds = new Set<number>();
    for (const row of chains) {
      if (!chainIds.includes(row.chainId))
        throw new Error(`ophis: unexpected chain ${row.chainId} for requested scope on ${date}`);
      if (!supportedChainIds.has(row.chainId))
        throw new Error(`ophis: unsupported chain ${row.chainId} returned for ${date}`);
      if (returnedChainIds.has(row.chainId))
        throw new Error(`ophis: duplicate chain ${row.chainId} returned for ${date}`);
      returnedChainIds.add(row.chainId);
    }

    const additiveUsdFields = ["volumeUsd", "feesUsd", "revenueUsd", "supplySideRevenueUsd"] as const;
    for (const field of additiveUsdFields) {
      const chainSum = chains.reduce((sum, row) => sum + row[field], 0);
      const tolerance = Math.max(1e-9, Math.abs(totals[field]) * 1e-12);
      if (Math.abs(totals[field] - chainSum) > tolerance)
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
 * @returns A validated row, `undefined` for a verified empty day, or `null` for a declared exclusion.
 * @throws If the chain is unsupported or the API response is stale, malformed,
 * duplicated, incomplete, or internally inconsistent.
 */
export const fetchOphisChainDay = async (options: FetchOptions): Promise<OphisChainDay | Awaited<ReturnType<typeof fetchOphisSolanaDay>> | undefined | null> => {
  if (options.chain === CHAIN.SOLANA) return fetchOphisSolanaDay(options.dateString);
  const config = ophisChainConfig[options.chain];
  if (!config) throw new Error(`ophis: unsupported DefiLlama chain ${options.chain}`);
  if (config.omit?.includes(options.dateString)) return null;
  const response = await fetchOphisDay(options.dateString, [config.id]);
  return response.chains.find(({ chainId }) => chainId === config.id);
};

/** Returns distinct users and transactions across the configured reporting chains. */
export const fetchOphisProtocolDay = async (options: FetchOptions): Promise<Pick<OphisProtocolDay, "users" | "transactions">> => {
  const activeEvmIds = Object.entries(ophisChainConfig)
    .filter(([chain, config]) => chain !== CHAIN.SOLANA && config.start <= options.dateString && !config.omit?.includes(options.dateString))
    .map(([, config]) => config.id);
  const { totals } = await fetchOphisDay(options.dateString, activeEvmIds);
  if (options.dateString < ophisChainConfig[CHAIN.SOLANA].start)
    return { users: totals.users, transactions: totals.transactions };
  const solana = await fetchOphisSolanaDay(options.dateString);
  // Solana account keys are 32 bytes and cannot duplicate EVM's 20-byte addresses.
  return { users: totals.users + solana.users, transactions: totals.transactions + solana.transactions };
};
