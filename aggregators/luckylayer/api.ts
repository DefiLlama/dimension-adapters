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
  const seen = new Set<string>();
  const rows: Receipt[] = [];
  let count: number | undefined;
  for (;;) {
    const page = await httpGet(`https://api.luckylayer.io/metrics/trades?date=${dateString}&limit=200&offset=${rows.length}`);
    count ??= page?.total;
    if (page?.complete !== true || page.date !== dateString || !Number.isSafeInteger(count) ||
        page.total !== count || !Array.isArray(page.trades) || page.trades.length > 200)
      throw Error("LuckyLayer: missing or unsettled day");
    for (const row of page.trades) {
      const id = row.chain + ":" + row.tx_hash;
      if (!row.chain || !row.tx_hash || !row.token_in || !row.time.startsWith(dateString + "T") ||
          seen.has(id) || row.delivery_tx !== undefined ||
          ![row.amount_in, row.fee, row.refund].every(x => typeof x === "string" && /^\d+$/.test(x)) ||
          (row.volume_usd !== null && (typeof row.volume_usd !== "string" || !/^\d+(\.\d+)?$/.test(row.volume_usd) || !Number.isFinite(Number(row.volume_usd)) || Number(row.amount_in) <= 0)))
        throw Error("LuckyLayer: invalid or duplicate trade");
      rows.push(row);
      seen.add(id);
    }
    if (rows.length === count && page.next_offset === null) return rows;
    if (!page.trades.length || rows.length >= page.total || page.next_offset !== rows.length)
      throw Error("LuckyLayer: inconsistent pagination");
  }
}

export async function totals(options: FetchOptions) {
  const rows: Receipt[] = options.preFetchedResults ?? await load(options);
  const chain = options.chain === CHAIN.AVAX ? "avalanche" : options.chain;
  let volume = new BigNumber(0), fees = new BigNumber(0), refunds = new BigNumber(0);
  for (const row of rows) {
    if (row.chain !== chain || row.volume_usd === null) continue;
    // Event-time input valuation. Refunds use the same input token and price.
    const usd = new BigNumber(row.volume_usd);
    volume = volume.plus(usd);
    fees = fees.plus(usd.times(row.fee).div(row.amount_in));
    refunds = refunds.plus(usd.times(row.refund).div(row.amount_in));
  }
  return { volume: volume.toNumber(), fees: fees.toNumber(), refunds: refunds.toNumber(), revenue: fees.minus(refunds).toNumber() };
}
