import { elastic } from "@defillama/sdk";
import { PromisePool } from "@supercharge/promise-pool";
import axios from "axios";
import BigNumber from "bignumber.js";
import { setTimeout as delay } from "node:timers/promises";
import { BaseAdapterChainConfig, FetchOptions, FetchResultV2 } from "../adapters/types";
import { queryAllium } from "./allium";
import { CHAIN } from "./chains";
import ADDRESSES from "./coreAssets.json";
import { getEnv } from "./env";
import { METRIC } from "./metrics";
import { RelayAppFeeRequest, RELAY_REQUESTS_API } from "./relay";

export { RELAY_REQUESTS_API };

// SmartX's spot fee collector, swap fee payer and Relay app fee recipient, respectively,
// verified against the trading and routing configurations on 2026-12-28.
// Direct Solana swaps pay USDC on-chain and never submit a Relay app fee.
export const SMARTX_SOLANA_FEE_WALLET = "oKS5uMcFcj6bNNhaMfDDe1pRK9NsFqF8odRiGpwiJtL";
export const SMARTX_SOLANA_GAS_SPONSOR = "3qVcRdwc19DHthaj1VodQ6fYXwX2ojuGftujnUiy7Ckg";
export const SMARTX_RELAY_FEE_WALLET = "0xc7dc076ab1a6b025d364169f9444398e7be13af7";

export const SOLANA_RELAY_CHAIN_ID = 792703809;
export const USDC_SOLANA = ADDRESSES.solana.USDC;

// Solana needs 2.5 hours to index. Allow two overlapping scanners up to 70% of Relay’s 20 RPS quota.
export const DEFAULT_ALLIUM_SOLANA_MIN_LAG_SEC = 9_000;
export const MAX_ALLOWED_RELAY_MAX_RPS = 7;
export const DEFAULT_RELAY_MAX_RPS = MAX_ALLOWED_RELAY_MAX_RPS;
// Overlap slow five-minute slices without increasing the process-wide dispatch rate.
export const DEFAULT_RELAY_SLICE_CONCURRENCY = 8;
// Each page gets 15s. An entire day (~960 pages) has 300s, in parallel with Allium.
export const DEFAULT_RELAY_PAGE_TIMEOUT_MS = 15_000;
export const DEFAULT_RELAY_TIMEOUT_MS = 300_000;
// Limit the wait for one Solana aggregate to two minutes within the parallel scan.
export const DEFAULT_ALLIUM_TIMEOUT_MS = 120_000;
// Allow 30 seconds beyond the longer upstream deadline for the full prefetch.
export const DEFAULT_PREFETCH_TIMEOUT_MS = 330_000;
// Back off on transient Relay failures, allowing three retries within the scan deadline.
export const RELAY_RETRY_DELAYS_MS = [2_000, 5_000, 10_000] as const;
export const RELAY_SLICE_SECONDS = 300;
// Warn when more than 5% of matched requests are excluded from volume.
export const RELAY_SKIP_WARN_RATIO_THRESHOLD = 0.05;
// Require five exclusions to avoid noisy warnings in low-activity windows.
export const RELAY_SKIP_WARN_MIN_COUNT = 5;

// SmartX-supported Relay chain IDs (https://api.relay.link/chains), including inactive Arc.
export const RELAY_CHAIN_ID_TO_CHAIN: Readonly<Record<number, string>> = Object.freeze({
  [SOLANA_RELAY_CHAIN_ID]: CHAIN.SOLANA,
  56: CHAIN.BSC,
  8453: CHAIN.BASE,
  1: CHAIN.ETHEREUM,
  4663: CHAIN.ROBINHOOD,
  5042: CHAIN.ARC,
  99901: CHAIN.ELYSIUM,
});

// First qualifying UTC spot dates, verified against live Relay appFees and the SmartX
// production database on 2026-12-29. Solana includes direct trades; Arc has no trades.
export const SMARTX_CHAIN_CONFIG: Readonly<Record<string, BaseAdapterChainConfig>> = Object.freeze({
  [CHAIN.SOLANA]: { start: "2026-09-23" },
  [CHAIN.BSC]: { start: "2026-10-23" },
  [CHAIN.ROBINHOOD]: { start: "2026-10-25" },
  [CHAIN.BASE]: { start: "2026-10-26" },
  [CHAIN.ETHEREUM]: { start: "2026-10-30" },
  [CHAIN.ELYSIUM]: { start: "2026-11-20" },
});

export const ACTIVE_SMARTX_CHAINS = Object.freeze(Object.keys(SMARTX_CHAIN_CONFIG));

function isActiveSmartXChain(chain: string) {
  return Object.prototype.hasOwnProperty.call(SMARTX_CHAIN_CONFIG, chain);
}

export class UnmappedSmartXChainError extends Error {
  readonly chainId?: number;

  constructor(message: string, chainId?: number) {
    super(message);
    this.name = "UnmappedSmartXChainError";
    this.chainId = chainId;
  }
}

export class InactiveSmartXChainError extends Error {
  readonly chain: string;
  readonly chainId?: number;

  constructor(message: string, chain: string, chainId?: number) {
    super(message);
    this.name = "InactiveSmartXChainError";
    this.chain = chain;
    this.chainId = chainId;
  }
}

export class SmartXTimeoutError extends Error {
  readonly scope?: string;
  readonly timeoutMs?: number;

  constructor(message: string, scope?: string, timeoutMs?: number) {
    super(message);
    this.name = "SmartXTimeoutError";
    this.scope = scope;
    this.timeoutMs = timeoutMs;
  }
}

export class SmartXDisabledError extends Error {
  constructor(message = "smartx-trading adapter is disabled via SMARTX_ADAPTER_DISABLED") {
    super(message);
    this.name = "SmartXDisabledError";
  }
}

export type SmartXAdapterKind = "dexs" | "fees";

export type FeesReportingMode = { readonly mode: "gross_fees_only"; readonly reason: string };

export type RelaySkipReason = "non_finite" | "fee_exceeds_volume" | "same_chain_price_divergence";

export type RelaySkipCounts = Record<RelaySkipReason, number>;

export interface SolanaSwapCoverageTelemetry {
  readonly sponsoredUsdcSwapCount: number;
  readonly matchedFeeTxnCount: number;
}

export interface SmartXPrefetchSnapshot {
  readonly adapterKind: SmartXAdapterKind;
  readonly window: {
    readonly startTimestamp: number;
    readonly endTimestamp: number;
  };
  readonly solanaOnchainVolumeUsdcRaw: bigint;
  readonly solanaOnchainFeeUsdcRaw: bigint;
  readonly relayVolumeByChain: Readonly<Record<string, number>>;
  readonly relayFeesByChain: Readonly<Record<string, number>>;
  readonly relaySkipCounts: Readonly<RelaySkipCounts>;
  readonly disabledChains: readonly string[];
  readonly solanaSwapCoverage?: SolanaSwapCoverageTelemetry;
}

export interface SmartXHttpRequestConfig {
  headers?: Record<string, string>;
  timeout?: number;
  maxRedirects?: number;
  signal?: AbortSignal;
  validateStatus?: (status: number) => boolean;
}

export interface SmartXHttpResponse<T = any> {
  status: number;
  data: T;
  headers?: Record<string, any>;
}

export interface SmartXLogger {
  info: (message: string) => void;
  warn: (message: string) => void;
  error?: (message: string) => void;
}

export interface SmartXConfigOverrides {
  solanaFeeWallet?: string;
  solanaGasSponsor?: string;
  relayFeeWallet?: string;
}

/** Optional boundary dependencies. Each prefetch captures its dependencies once. */
export interface SmartXTestDeps {
  httpGet?: (url: string, config?: SmartXHttpRequestConfig) => Promise<SmartXHttpResponse>;
  queryAllium?: (sqlQuery: string) => Promise<any[]>;
  nowMs?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  logger?: SmartXLogger;
  addRuntimeLog?: (payload: Record<string, any>) => Promise<void> | void;
  configOverrides?: SmartXConfigOverrides;
}

let activeTestDeps: SmartXTestDeps | null = null;

export function __setSmartXTestDepsForTesting(deps: SmartXTestDeps | null): void {
  activeTestDeps = deps;
}

export function __resetSmartXTestDepsForTesting(): void {
  activeTestDeps = null;
}

export function __getSmartXTestDepsForTesting(): SmartXTestDeps | null {
  return activeTestDeps;
}

type Window = SmartXPrefetchSnapshot["window"];

function positiveSetting(name: string, fallback: number, max = 2_147_483_647): number {
  // Node timers above signed int32 wrap to 1 ms. SmartX settings aren't in getEnv's allowlist.
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  if (!/^[1-9]\d*$/.test(raw) || Number(raw) > max) throw new Error(`${name} must be an integer in [1, ${max}]`);
  return Number(raw);
}

function validateSmartXConfig(overrides?: SmartXConfigOverrides) {
  const { solanaFeeWallet, solanaGasSponsor, relayFeeWallet } = {
    solanaFeeWallet: SMARTX_SOLANA_FEE_WALLET,
    solanaGasSponsor: SMARTX_SOLANA_GAS_SPONSOR,
    relayFeeWallet: SMARTX_RELAY_FEE_WALLET,
    ...overrides,
  };
  // Only the audited accounts may be queried, even if an alternative is a well-formed address.
  const solanaAddress = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
  if (!solanaAddress.test(solanaFeeWallet) || !solanaAddress.test(solanaGasSponsor) ||
      solanaFeeWallet === solanaGasSponsor || solanaFeeWallet !== SMARTX_SOLANA_FEE_WALLET ||
      solanaGasSponsor !== SMARTX_SOLANA_GAS_SPONSOR || !/^0x[0-9a-f]{40}$/i.test(relayFeeWallet) ||
      relayFeeWallet.toLowerCase() !== SMARTX_RELAY_FEE_WALLET) {
    throw new Error("Invalid SmartX spot fee or sponsor address");
  }
}

function settings({ startTimestamp, endTimestamp }: Window, deps: SmartXTestDeps) {
  if (process.env.SMARTX_ADAPTER_DISABLED === "1") throw new SmartXDisabledError();
  validateSmartXConfig(deps.configOverrides);
  const disabled = new Set((process.env.SMARTX_DISABLED_CHAINS ?? "").toLowerCase().split(",").map(s => s.trim()).filter(Boolean));
  const now = Math.floor((deps.nowMs ?? Date.now)() / 1000);
  if (!Number.isSafeInteger(startTimestamp) || !Number.isSafeInteger(endTimestamp) ||
      startTimestamp < 0 || endTimestamp <= startTimestamp || endTimestamp > now) {
    throw new Error("Invalid SmartX time window");
  }
  const lag = positiveSetting("SMARTX_SOLANA_MIN_LAG_SEC", DEFAULT_ALLIUM_SOLANA_MIN_LAG_SEC);
  if (!disabled.has(CHAIN.SOLANA) && endTimestamp > now - lag) {
    throw new Error(`Allow ${lag}s for Allium Solana indexing lag`);
  }

  const apiKey = String(getEnv("RELAY_API_KEY") ?? "").trim();
  if (!apiKey) throw new Error("RELAY_API_KEY is required");
  if (!disabled.has(CHAIN.SOLANA) && !getEnv("ALLIUM_API_KEY")?.trim()) throw new Error("ALLIUM_API_KEY is required");
  return {
    disabled, apiKey,
    maxRps: positiveSetting("SMARTX_RELAY_MAX_RPS", DEFAULT_RELAY_MAX_RPS, MAX_ALLOWED_RELAY_MAX_RPS),
    pageMs: positiveSetting("SMARTX_RELAY_PAGE_TIMEOUT_MS", DEFAULT_RELAY_PAGE_TIMEOUT_MS),
    relayMs: positiveSetting("SMARTX_RELAY_TIMEOUT_MS", DEFAULT_RELAY_TIMEOUT_MS),
    alliumMs: positiveSetting("SMARTX_ALLIUM_TIMEOUT_MS", DEFAULT_ALLIUM_TIMEOUT_MS),
    prefetchMs: positiveSetting("SMARTX_PREFETCH_TIMEOUT_MS", DEFAULT_PREFETCH_TIMEOUT_MS),
  };
}

type Settings = ReturnType<typeof settings>;

// Reject even if an upstream ignores cancellation. Abort the underlying work and remove
// parent listeners on every exit, including a sibling failing inside Promise.all.
async function withHardTimeout<T>(
  scope: string, ms: number, run: (signal: AbortSignal) => Promise<T>, parent?: AbortSignal
): Promise<T> {
  parent?.throwIfAborted();
  const controller = new AbortController();
  const { signal } = controller;
  const cancel = () => controller.abort(parent?.reason);
  parent?.addEventListener("abort", cancel, { once: true });
  const timeout = setTimeout(() => controller.abort(new SmartXTimeoutError(`SmartX ${scope} timed out after ${ms}ms`, scope, ms)), ms);
  let rejectOnAbort: () => void;
  const aborted = new Promise<never>((_, reject) => {
    rejectOnAbort = () => reject(signal.reason);
    signal.addEventListener("abort", rejectOnAbort, { once: true });
  });
  try {
    return await Promise.race([aborted, (async () => run(signal))()]);
  } catch (error) {
    controller.abort(error);
    throw error;
  } finally {
    clearTimeout(timeout);
    parent?.removeEventListener("abort", cancel);
    signal.removeEventListener("abort", rejectOnAbort!);
  }
}

const PROCESS_NONCE = `${process.pid}-${Date.now()}`;
let sqlAttemptSeq = 0;

function solanaSql(kind: SmartXAdapterKind, { startTimestamp, endTimestamp }: Window) {
  const range = `block_timestamp >= TO_TIMESTAMP_NTZ(${startTimestamp}) AND block_timestamp < TO_TIMESTAMP_NTZ(${endTimestamp})`;
  // Probe the next 15 minutes on both tables. Only a fully indexed empty set means zero.
  const probe = `block_timestamp >= TO_TIMESTAMP_NTZ(${endTimestamp}) AND block_timestamp < TO_TIMESTAMP_NTZ(${endTimestamp + 900})`;
  const sponsored = `${range} AND signer = '${SMARTX_SOLANA_GAS_SPONSOR}'
        AND (token_sold_mint = '${USDC_SOLANA}' OR token_bought_mint = '${USDC_SOLANA}')`;
  // SmartX's server signs as fee payer and appends a top-level SPL Token TransferChecked
  // to the dedicated spot fee wallet. Inner CPI transfers in the same swap are unrelated.
  const feeTransfers = `FROM solana.assets.transfers
      WHERE ${range}
        AND mint = '${USDC_SOLANA}' AND transfer_type = 'spl_token_transfer'
        AND inner_instruction_index IS NULL
        AND signer = '${SMARTX_SOLANA_GAS_SPONSOR}' AND to_address = '${SMARTX_SOLANA_FEE_WALLET}'
        AND COALESCE(from_address, '') NOT IN ('${SMARTX_SOLANA_FEE_WALLET}', '${SMARTX_SOLANA_GAS_SPONSOR}')`;
  // COUNT_IF can be NULL if no rows match. Never default the monetary sums to zero.
  const badFees = "COALESCE(COUNT_IF(raw_amount IS NULL OR raw_amount <= 0), 0)";
  const fees = `agg AS (
      SELECT COUNT(DISTINCT txn_id) AS fee_tx_count, ${badFees} AS bad_rows, SUM(raw_amount)::VARCHAR AS total_fee_raw
      ${feeTransfers}
        AND txn_id IN (SELECT DISTINCT txn_id FROM solana.dex.trades WHERE ${sponsored})
    )`;
  // Aggregate split USDC legs before joining fees. The sponsor also pays for transactions
  // without a matching fee, which are counted for coverage only. Buys pay before routing, sells after.
  const volume = `fee_txs AS (
      SELECT txn_id, ${badFees} AS bad_fee_rows, SUM(raw_amount) AS fee_raw
      ${feeTransfers}
      GROUP BY txn_id
    ),
    sponsored_swaps AS (
      SELECT txn_id,
        SUM(IFF(token_sold_mint = '${USDC_SOLANA}', token_sold_amount_raw, 0)) AS sold_usdc_raw,
        SUM(IFF(token_bought_mint = '${USDC_SOLANA}', token_bought_amount_raw, 0)) AS bought_usdc_raw,
        COALESCE(COUNT_IF(
          (token_sold_mint = '${USDC_SOLANA}' AND (token_sold_amount_raw IS NULL OR token_sold_amount_raw <= 0)) OR
          (token_bought_mint = '${USDC_SOLANA}' AND (token_bought_amount_raw IS NULL OR token_bought_amount_raw <= 0))
        ), 0) AS bad_swap_rows
      FROM solana.dex.trades
      WHERE ${sponsored}
      GROUP BY txn_id
    ),
    native_swaps AS (
      SELECT s.*, f.fee_raw, f.bad_fee_rows
      FROM sponsored_swaps s JOIN fee_txs f ON s.txn_id = f.txn_id
    ),
    agg AS (
      SELECT COUNT(*) AS swap_count,
        COUNT(*) AS matched_fee_txn_count,
        (SELECT COUNT(*) FROM sponsored_swaps) AS sponsored_usdc_swap_count,
        COALESCE(SUM(bad_fee_rows + bad_swap_rows), 0) +
          COALESCE(COUNT_IF(GREATEST(sold_usdc_raw, bought_usdc_raw) <= 0 OR fee_raw IS NULL OR fee_raw <= 0), 0) AS bad_rows,
        SUM(CASE WHEN sold_usdc_raw >= bought_usdc_raw THEN sold_usdc_raw + fee_raw
                 ELSE bought_usdc_raw END)::VARCHAR AS total_volume_usdc_raw
      FROM native_swaps
    )`;

  // Allium extracts the first table by splitting the SQL on "from". Keep the nonce last:
  // the shared helper caches run IDs by exact SQL, including failed attempts.
  return `WITH ${kind === "dexs" ? volume : fees},
    checks AS (
      SELECT EXISTS (SELECT 1 FROM solana.dex.trades WHERE ${probe}) AS dex_indexed,
             EXISTS (SELECT 1 FROM solana.assets.transfers WHERE ${probe}) AS transfers_indexed
    )
    SELECT c.dex_indexed, c.transfers_indexed, a.* FROM checks c CROSS JOIN agg a
    -- smartx:${kind}:${startTimestamp}:${endTimestamp}:${PROCESS_NONCE}:${++sqlAttemptSeq}\n`;
}

function count(value: unknown): number {
  if (typeof value === "string" && /^\d+$/.test(value)) value = Number(value);
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new Error("Invalid Allium count");
  return value;
}

type SolanaResult = { raw: bigint; coverage?: SolanaSwapCoverageTelemetry };

function parseSolana(kind: SmartXAdapterKind, rows: unknown): SolanaResult {
  if (!Array.isArray(rows) || rows.length !== 1 || !rows[0]) throw new Error("Expected one SmartX Allium row");
  const row = rows[0];
  if (row.dex_indexed !== true || row.transfers_indexed !== true) throw new Error("Allium has not indexed both Solana tables past the window");
  if (count(row.bad_rows) !== 0) throw new Error("Allium reported bad_rows in SmartX transfers or swaps");

  const volume = kind === "dexs";
  const size = count(volume ? row.swap_count : row.fee_tx_count);
  const total = volume ? row.total_volume_usdc_raw : row.total_fee_raw;
  // Allium can omit the NULL sum of an indexed empty set.
  const validTotal = size === 0
    ? total == null || total === "0"
    : typeof total === "string" && /^[1-9]\d*$/.test(total);
  if (!validTotal) {
    throw new Error("Allium USDC total is inconsistent with the transaction count");
  }
  const raw = size === 0 ? 0n : BigInt(total);
  if (!volume) return { raw };
  const sponsoredUsdcSwapCount = count(row.sponsored_usdc_swap_count);
  const matchedFeeTxnCount = count(row.matched_fee_txn_count);
  if (matchedFeeTxnCount !== size || size > sponsoredUsdcSwapCount) throw new Error("Invalid Solana fee coverage counts");
  return { raw, coverage: Object.freeze({ sponsoredUsdcSwapCount, matchedFeeTxnCount }) };
}

// All scans and retries on the same process clock use one burst-free schedule, including
// different windows. Recheck after waking so a delayed event loop cannot release a burst.
const monotonicMs = () => performance.now();
const nextDispatch = new WeakMap<() => number, number>();
const sleep = (ms: number, signal?: AbortSignal) => delay(ms, undefined, { signal });

async function relayPage(url: string, config: Settings, deps: SmartXTestDeps, signal: AbortSignal) {
  const now = deps.nowMs ?? monotonicMs;
  const wait = deps.sleep ?? sleep;
  const minIntervalMs = Math.ceil(1000 / config.maxRps);
  const httpGet = deps.httpGet ?? axios.get.bind(axios);
  for (let attempt = 0; ; attempt++) {
    while (true) {
      signal.throwIfAborted();
      const remaining = (nextDispatch.get(now) ?? 0) - now();
      if (remaining <= 0) break;
      await wait(Math.ceil(remaining), signal);
    }

    // No yield between claiming this slot and dispatching the HTTP request.
    let response: SmartXHttpResponse | undefined;
    let failure: Error | undefined;
    try {
      response = await withHardTimeout("Relay page", config.pageMs, pageSignal => {
        try {
          return httpGet(url, {
            headers: { "x-api-key": config.apiKey }, validateStatus: () => true, maxRedirects: 0,
            signal: pageSignal, timeout: config.pageMs,
          });
        } finally {
          nextDispatch.set(now, now() + minIntervalMs);
        }
      }, signal);
    } catch (error) {
      signal.throwIfAborted();
      // Never propagate an axios error, message, body, URL or config: all can contain credentials.
      const status = (error as { response?: { status?: number } } | null)?.response?.status;
      if (status !== undefined) response = { status, data: null };
      else if (error instanceof SmartXTimeoutError) failure = error;
      else if (axios.isAxiosError(error) && (error.code === "ECONNABORTED" || error.code === "ETIMEDOUT")) {
        failure = new SmartXTimeoutError("Relay page timed out", "Relay page", config.pageMs);
      } else failure = new Error("Relay transport failure");
    }
    if (response) {
      const { status, data } = response;
      if (status === 200) {
        if (!Array.isArray(data?.requests) || (data.continuation != null && typeof data.continuation !== "string")) {
          throw new Error("Malformed Relay page");
        }
        return data as { requests: RelayRecord[]; continuation?: string };
      }
      if (!Number.isInteger(status)) throw new Error("Invalid Relay HTTP status");
      failure = new Error(`Relay HTTP ${status}`);
      if (status !== 429 && (status < 500 || status >= 600)) throw failure;
    }
    if (attempt >= RELAY_RETRY_DELAYS_MS.length) throw failure ?? new Error("Missing Relay response");
    await wait(RELAY_RETRY_DELAYS_MS[attempt], signal);
  }
}

type AppFee = { recipient?: string | null; amountUsd?: string | number | null };
type Currency = { currency?: { chainId?: number }; amountUsd?: string | number };
type RelayRecord = {
  id?: string;
  requestId?: string;
  status?: string;
  createdAt?: string | number | null;
  data?: {
    appFees?: { actual?: AppFee[] | null; quoted?: AppFee[] | null };
    route?: { actual?: { origin?: { inputCurrency?: Currency; outputCurrency?: Currency }; destination?: { outputCurrency?: Currency } } };
  };
};

function usd(value: unknown) {
  if (typeof value === "number") return value;
  if (typeof value !== "string" || !/^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value)) return NaN;
  return Number(value);
}

function isSmartXFee(fee: AppFee) {
  return typeof fee?.recipient === "string" && fee.recipient.toLowerCase() === SMARTX_RELAY_FEE_WALLET;
}

function parseRelayRequest(record: RelayRecord): RelayAppFeeRequest | undefined {
  if (!record || !record.data) throw new Error("Missing Relay request data");
  if (record.status !== undefined && record.status !== "success") return;
  const { appFees, route } = record.data;
  // A quote can identify the integrator but can never supply the paid amount.
  const paid = (appFees?.actual ?? []).filter(isSmartXFee);
  if (!paid.length && !appFees?.quoted?.some(isSmartXFee)) return;
  const input = route?.actual?.origin?.inputCurrency;
  const output = route?.actual?.destination?.outputCurrency ?? route?.actual?.origin?.outputCurrency;
  const feeUsd = paid.reduce((sum, fee) => {
    const amount = usd(fee.amountUsd);
    return amount >= 0 ? sum.plus(amount) : new BigNumber(NaN);
  }, new BigNumber(0));
  return {
    fromChainId: input?.currency?.chainId, toChainId: output?.currency?.chainId,
    inUsd: usd(input?.amountUsd), outUsd: usd(output?.amountUsd),
    feeUsd: appFees?.actual ? feeUsd.toNumber() : NaN,
  };
}

function relayCreatedAtMs(createdAt: RelayRecord["createdAt"]): number {
  if (typeof createdAt === "number" && Number.isFinite(createdAt)) {
    // For SmartX dates, Unix milliseconds have 13 digits and Unix seconds have 10.
    return Math.abs(createdAt) < 1e12 ? createdAt * 1000 : createdAt;
  }
  if (typeof createdAt === "string" && /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(createdAt)) {
    const timestamp = Date.parse(createdAt);
    if (Number.isFinite(timestamp)) return timestamp;
  }
  throw new Error("Missing or invalid SmartX Relay createdAt");
}

function* relaySlices({ startTimestamp, endTimestamp }: Window) {
  for (let from = startTimestamp; from < endTimestamp; from += RELAY_SLICE_SECONDS) {
    // Relay compares createdAt in milliseconds: subtracting a second loses the final 999 ms.
    // Keep both endpoints; the half-open window and seen IDs handle the shared boundaries.
    yield { from, to: Math.min(from + RELAY_SLICE_SECONDS, endTimestamp) };
  }
}

async function fetchSmartXRelayAppFees(window: Window, config: Settings, deps: SmartXTestDeps, signal: AbortSignal) {
  const matches: RelayAppFeeRequest[] = [];
  const seen = new Set<string>();
  await PromisePool.withConcurrency(DEFAULT_RELAY_SLICE_CONCURRENCY)
    .for(relaySlices(window))
    .handleError(error => { throw error; })
    .process(async ({ from, to }) => {
      const url = `${RELAY_REQUESTS_API}?features=app_fees&status=success&startTimestamp=${from}&endTimestamp=${to}&limit=100&sortBy=createdAt&sortDirection=asc`;
      const cursors = new Set<string>();
      let continuation: string | undefined;
      do {
        const page = await relayPage(url + (continuation ? `&continuation=${encodeURIComponent(continuation)}` : ""), config, deps, signal);
        for (const record of page.requests) {
          const request = parseRelayRequest(record);
          if (!request) continue;
          const createdAtMs = relayCreatedAtMs(record.createdAt);
          if (createdAtMs < window.startTimestamp * 1000 || createdAtMs >= window.endTimestamp * 1000) continue;
          const id = record.id ?? record.requestId;
          if (id && seen.has(id)) continue;
          if (id) seen.add(id);
          matches.push(request);
        }
        continuation = page.continuation;
        if (continuation) {
          if (cursors.has(continuation)) throw new Error("Repeated Relay continuation");
          cursors.add(continuation);
        }
      } while (continuation);
    });
  return matches;
}

// Only outstanding raw Relay requests are shared. If one consumer loses Allium, the other
// keeps the scan alive. When the last consumer leaves, cancel all page requests and waits.
type RelayFlight = { promise: Promise<RelayAppFeeRequest[]>; controller: AbortController; consumers: number };
const flights = new Map<string, RelayFlight>();

function acquireRelay(window: Window, config: Settings, deps: SmartXTestDeps) {
  const key = `${window.startTimestamp}:${window.endTimestamp}`;
  let flight = flights.get(key);
  if (!flight) {
    const controller = new AbortController();
    const promise = withHardTimeout("Relay window", config.relayMs,
      signal => fetchSmartXRelayAppFees(window, config, deps, signal), controller.signal
    ).finally(() => {
      if (flights.get(key)?.promise === promise) flights.delete(key);
    });
    flight = { promise, controller, consumers: 0 };
    flights.set(key, flight);
  }
  const shared = flight;
  shared.consumers++;
  return {
    requests: shared.promise,
    release() {
      if (--shared.consumers === 0 && flights.get(key) === shared) {
        flights.delete(key);
        shared.controller.abort();
      }
    },
  };
}

type RelayAttributionResult =
  | { kind: "trade"; chain: string; volumeUsd: number; feeUsd: number }
  | { kind: "fee_only"; chain: string; feeUsd: number; reason: RelaySkipReason }
  | { kind: "skip"; reason: RelaySkipReason }
  | { kind: "disabled" };

function mappedChain(id?: number) {
  if (typeof id !== "number" || !Number.isSafeInteger(id) || !RELAY_CHAIN_ID_TO_CHAIN[id]) {
    throw new UnmappedSmartXChainError("Unknown or missing SmartX Relay chain ID", typeof id === "number" ? id : undefined);
  }
  return RELAY_CHAIN_ID_TO_CHAIN[id];
}

function attributeRelayRequest(request: RelayAppFeeRequest, disabled: ReadonlySet<string>): RelayAttributionResult {
  const { fromChainId, toChainId, inUsd, outUsd, feeUsd } = request;
  const from = mappedChain(fromChainId);
  const to = mappedChain(toChainId);
  // Solana is the settlement side of cross-chain trades. Only the asset chain can disable one.
  const chain = from === CHAIN.SOLANA ? to : from;
  if (disabled.has(chain)) return { kind: "disabled" };
  for (const [leg, id] of [[from, fromChainId], [to, toChainId]] as const) {
    if (!isActiveSmartXChain(leg)) throw new InactiveSmartXChainError(`Unlisted SmartX chain: ${leg}`, leg, id);
  }
  if (from !== to && from !== CHAIN.SOLANA && to !== CHAIN.SOLANA) {
    throw new Error("Unsupported SmartX cross-chain route without a Solana settlement leg");
  }

  if (!Number.isFinite(feeUsd) || feeUsd < 0) return { kind: "skip", reason: "non_finite" };
  // Relay reports the paid app fee independently of the swap's token valuations.
  const unpriced = { kind: "fee_only", chain, feeUsd, reason: "non_finite" } as const;
  const pricedIn = Number.isFinite(inUsd) && inUsd > 0;
  const pricedOut = Number.isFinite(outUsd) && outUsd > 0;
  // Beyond a factor of two the long-tail token price is unreliable. Only a cross-chain
  // sale has an independent USDC payout that can recover its gross value.
  const divergent = inUsd > 2 * outUsd || outUsd > 2 * inUsd;
  let volumeUsd = inUsd;
  if (from === to) {
    if (!pricedIn || !pricedOut) return unpriced;
    if (divergent) return { kind: "fee_only", chain, feeUsd, reason: "same_chain_price_divergence" };
  } else if (to === CHAIN.SOLANA) {
    if (!pricedOut) return unpriced;
    if (!pricedIn || divergent) volumeUsd = new BigNumber(outUsd).plus(feeUsd).toNumber();
  }

  if (!Number.isFinite(volumeUsd) || volumeUsd <= 0) return unpriced;
  if (feeUsd > volumeUsd) return { kind: "skip", reason: "fee_exceeds_volume" };
  return { kind: "trade", chain, volumeUsd, feeUsd };
}

function aggregateRelay(requests: RelayAppFeeRequest[], disabled: ReadonlySet<string>) {
  const volumes = new Map<string, BigNumber>();
  const fees = new Map<string, BigNumber>();
  const skips: RelaySkipCounts = { non_finite: 0, fee_exceeds_volume: 0, same_chain_price_divergence: 0 };
  for (const request of requests) {
    const result = attributeRelayRequest(request, disabled);
    if (result.kind === "disabled") continue;
    if (result.kind !== "trade") skips[result.reason]++;
    if (result.kind === "skip") continue;
    const { chain, feeUsd } = result;
    if (result.kind === "trade") {
      volumes.set(chain, (volumes.get(chain) ?? new BigNumber(0)).plus(result.volumeUsd));
    }
    fees.set(chain, (fees.get(chain) ?? new BigNumber(0)).plus(feeUsd));
  }
  const chains = Object.keys(SMARTX_CHAIN_CONFIG);
  const totals = (values: Map<string, BigNumber>) => Object.freeze(Object.fromEntries(chains.map(chain => {
    const amount = values.get(chain)?.toNumber() ?? 0;
    if (!Number.isFinite(amount)) throw new Error("Invalid SmartX aggregate");
    return [chain, amount];
  })));
  return {
    relayVolumeByChain: totals(volumes),
    relayFeesByChain: totals(fees),
    relaySkipCounts: Object.freeze(skips),
  };
}

function logRun(
  deps: SmartXTestDeps, kind: SmartXAdapterKind, window: Window, started: number,
  total: number | undefined, snapshot?: SmartXPrefetchSnapshot
) {
  const logger = deps.logger ?? console;
  const skipped = snapshot && Object.values(snapshot.relaySkipCounts).reduce((a, b) => a + b, 0);
  const ratio = skipped === undefined ? null : total ? skipped / total : 0;
  const coverage = snapshot?.solanaSwapCoverage;
  const metrics = {
    ...snapshot?.relaySkipCounts, total_raw: total ?? null, skip_ratio: ratio,
    sponsored_usdc_swap_count: coverage?.sponsoredUsdcSwapCount,
    matched_fee_txn_count: coverage?.matchedFeeTxnCount,
    kind, ...window, success: !!snapshot,
  };
  const reportFailure = async () => {
    try {
      await logger.error?.("[smartx-trading] Could not record runtime telemetry");
    } catch {
      // A failing fallback logger must not override the prefetch result in finally.
    }
  };
  try {
    const line = `[smartx-trading] relay_skips=${JSON.stringify(metrics)}`;
    const log = deps.addRuntimeLog ?? elastic.addRuntimeLog;
    void Promise.resolve().then(() => log({
      metadata: { application: "smartx-trading", relay_skips: metrics },
      runtime: (Date.now() - started) / 1000, success: !!snapshot,
    })).catch(reportFailure);
    void Promise.resolve(logger.info(line)).catch(reportFailure);
    if (ratio !== null && ratio > RELAY_SKIP_WARN_RATIO_THRESHOLD && skipped !== undefined && skipped >= RELAY_SKIP_WARN_MIN_COUNT) {
      void Promise.resolve(logger.warn(`WARN ${line}`)).catch(reportFailure);
    }
  } catch {
    void reportFailure();
  }
}

/** Read both sources once per adapter window. A failed or partial read never produces balances. */
export async function prefetchSmartX(kind: SmartXAdapterKind, options: FetchOptions): Promise<SmartXPrefetchSnapshot> {
  const deps = activeTestDeps ?? {};
  const started = Date.now();
  const { startTimestamp, endTimestamp } = options;
  const window = Object.freeze({ startTimestamp, endTimestamp });
  let total: number | undefined;
  let snapshot: SmartXPrefetchSnapshot | undefined;
  try {
    const config = settings(window, deps);
    const flight = acquireRelay(window, config, deps);
    try {
      snapshot = await withHardTimeout("prefetch", config.prefetchMs, async signal => {
        // The Allium helper does not expose cancellation of its internal retries or pool slot.
        // This deadline bounds our wait only. A new SQL nonce isolates the next run.
        const [relay, solana] = await Promise.all([
          flight.requests.then(requests => {
            total = requests.length;
            return aggregateRelay(requests, config.disabled);
          }),
          config.disabled.has(CHAIN.SOLANA) ? undefined : withHardTimeout("Allium", config.alliumMs, async () => {
            try {
              const rows = await (deps.queryAllium ?? queryAllium)(solanaSql(kind, window));
              return parseSolana(kind, rows);
            } catch (error) {
              if (!axios.isAxiosError(error)) throw error;
              // Never forward an Axios request, response body or headers containing the API key.
              const status = error.response?.status ?? error.status;
              if (typeof status === "number" && Number.isInteger(status) && status >= 100 && status < 600) {
                throw new Error(`Allium HTTP ${status}`);
              }
              throw new Error("Allium transport failure");
            }
          }, signal),
        ]);
        return Object.freeze({
          adapterKind: kind, window,
          disabledChains: Object.freeze([...config.disabled]),
          solanaOnchainVolumeUsdcRaw: kind === "dexs" && solana ? solana.raw : 0n,
          solanaOnchainFeeUsdcRaw: kind === "fees" && solana ? solana.raw : 0n,
          solanaSwapCoverage: solana?.coverage,
          ...relay,
        });
      });
      return snapshot;
    } finally {
      flight.release();
    }
  } finally {
    logRun(deps, kind, window, started, total, snapshot);
  }
}

function snapshotFor(kind: SmartXAdapterKind, options: FetchOptions): SmartXPrefetchSnapshot {
  const snapshot: SmartXPrefetchSnapshot | undefined = options.preFetchedResults;
  if (snapshot?.adapterKind !== kind || snapshot.window.startTimestamp !== options.startTimestamp ||
      snapshot.window.endTimestamp !== options.endTimestamp || !isActiveSmartXChain(options.chain)) {
    throw new Error("Missing or mismatched SmartX prefetch snapshot");
  }
  return snapshot;
}

/** Preserve direct USDC raw units and add only the independently booked Relay USD value. */
export async function fetchSmartXVolume(options: FetchOptions): Promise<FetchResultV2> {
  const snapshot = snapshotFor("dexs", options);
  if (snapshot.disabledChains.includes(options.chain)) throw new SmartXDisabledError(`SmartX chain disabled: ${options.chain}`);
  const dailyVolume = options.createBalances();
  if (options.chain === CHAIN.SOLANA) dailyVolume.add(USDC_SOLANA, snapshot.solanaOnchainVolumeUsdcRaw.toString());
  dailyVolume.addUSDValue(snapshot.relayVolumeByChain[options.chain]);
  return { dailyVolume };
}

/** Report only gross trading fees. Off-chain payouts cannot be attributed to individual chains. */
export async function fetchSmartXFees(options: FetchOptions): Promise<Pick<FetchResultV2, "dailyFees">> {
  const snapshot = snapshotFor("fees", options);
  if (snapshot.disabledChains.includes(options.chain)) throw new SmartXDisabledError(`SmartX chain disabled: ${options.chain}`);
  const dailyFees = options.createBalances();
  if (options.chain === CHAIN.SOLANA) dailyFees.add(USDC_SOLANA, snapshot.solanaOnchainFeeUsdcRaw.toString(), METRIC.TRADING_FEES);
  dailyFees.addUSDValue(snapshot.relayFeesByChain[options.chain], METRIC.TRADING_FEES);
  return { dailyFees };
}
