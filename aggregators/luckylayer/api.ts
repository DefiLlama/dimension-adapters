import BigNumber from "bignumber.js";
import type { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { httpGet } from "../../utils/fetchURL";

type Receipt = {
  chain: string; tx_hash: string; time: string; token_in: string;
  amount_in: string; fee: string; refund: string; volume_usd: string | null;
};
const evmStart = "2026-11-29";
export const source = () => ({
  // The API releases a complete UTC day at once and has no intraday endpoint.
  version: 1,
  adapter: {
    [CHAIN.SOLANA]: { start: "2026-11-18" },
    [CHAIN.ETHEREUM]: { start: evmStart },
    [CHAIN.BASE]: { start: evmStart },
    [CHAIN.BSC]: { start: evmStart },
    [CHAIN.ARBITRUM]: { start: evmStart },
    [CHAIN.POLYGON]: { start: evmStart },
    [CHAIN.AVAX]: { start: evmStart },
    [CHAIN.ROBINHOOD]: { start: "2026-12-17" },
  },
  prefetch: load as unknown as NonNullable<SimpleAdapter["prefetch"]>,
});

async function load({ dateString }: FetchOptions) {
  const rows: Receipt[] = [];
  let count: number | undefined;
  // Bound stalled feeds and stop on unexpectedly large days rather than truncate.
  const deadline = Date.now() + 30_000;
  for (let i = 0; i < 50; i++) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw Error("LuckyLayer: receipt deadline exceeded");
    const config = { timeout: Math.min(8_000, remaining), maxContentLength: 1_048_576, signal: AbortSignal.timeout(remaining) };
    const page = await httpGet(`https://api.luckylayer.io/metrics/trades?date=${dateString}&limit=200&offset=${rows.length}`, config);
    count ??= page?.total;
    if (page?.complete !== true || page.date !== dateString || !Number.isSafeInteger(count) ||
        page.total > 10_000 || page.total !== count || !Array.isArray(page.trades) || page.trades.length > 200)
      throw Error("LuckyLayer: missing or unsettled day");
    for (const row of page.trades) {
      if (typeof row?.chain !== "string" || !row.chain) throw Error("LuckyLayer: missing chain");
      rows.push(row);
    }
    if (rows.length === count && page.next_offset === null) return rows;
    if (!page.trades.length || rows.length >= page.total || page.next_offset !== rows.length)
      throw Error("LuckyLayer: inconsistent pagination");
  }
  throw Error("LuckyLayer: too many receipt pages");
}

export async function totals(options: FetchOptions) {
  const rows: Receipt[] = options.preFetchedResults ?? await load(options);
  const chain = options.chain === CHAIN.AVAX ? "avalanche" : options.chain;
  let volume = new BigNumber(0), fees = new BigNumber(0), refunds = new BigNumber(0);
  // Pagination is shared. Validate each chain inside the runner's chain boundary.
  const seen = new Set<string>();
  for (const row of rows) {
    if (row.chain !== chain) continue;
    if (!row.tx_hash || !row.token_in || typeof row.time !== "string" ||
        !row.time.startsWith(options.dateString + "T") || !Number.isFinite(Date.parse(row.time)) ||
        seen.has(row.tx_hash) || "delivery_tx" in row ||
        ![row.amount_in, row.fee, row.refund].every(x => typeof x === "string" && /^\d+$/.test(x)) ||
        (row.volume_usd !== null && (typeof row.volume_usd !== "string" || !/^\d+(\.\d+)?$/.test(row.volume_usd) ||
          !Number.isFinite(Number(row.volume_usd)) || Number(row.amount_in) <= 0)))
      throw Error("LuckyLayer: invalid or duplicate trade for " + chain);
    seen.add(row.tx_hash);
    if (row.volume_usd === null) continue;
    // Event-time input valuation. Refunds use the same input token and price.
    const usd = new BigNumber(row.volume_usd);
    volume = volume.plus(usd);
    fees = fees.plus(usd.times(row.fee).div(row.amount_in));
    refunds = refunds.plus(usd.times(row.refund).div(row.amount_in));
  }
  return { volume: volume.toNumber(), fees: fees.toNumber(), refunds: refunds.toNumber(), revenue: fees.minus(refunds).toNumber() };
}
