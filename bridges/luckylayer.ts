import ADDRESSES from "../helpers/coreAssets.json";
import type { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { httpGet } from "../utils/fetchURL";

// LuckyBridge settles USDC over CCTP. The daily receipt feed joins the EVM and
// Solana deployments across upgrades, including fallback payouts and HyperCore
// handoffs. Only settled transfers matched to LuckyLayer builds appear here.
// Both observed legs are grouped by the UTC day of the source transaction.
const network = new Map([
  ["ethereum", CHAIN.ETHEREUM], ["base", CHAIN.BASE], ["arbitrum", CHAIN.ARBITRUM],
  ["optimism", CHAIN.OPTIMISM], ["avalanche", CHAIN.AVAX], ["polygon", CHAIN.POLYGON],
  ["solana", CHAIN.SOLANA], ["hyperevm", CHAIN.HYPERLIQUID],
]);

// All legs are native six-decimal USDC. Use the SDK price, as in cashmere.ts.
const USDC = "ethereum:" + ADDRESSES.ethereum.USDC;
type Leg = { outgoing: string[]; incoming: string[] };
type Day = Record<string, Leg>;

async function prefetch({ dateString }: FetchOptions): Promise<Day> {
  const legs: Day = {};
  for (const chain of network.values()) legs[chain] = { outgoing: [], incoming: [] };
  const seen = new Set<string>();
  let total: number | undefined;
  for (;;) {
    const page = await httpGet(`https://api.luckylayer.io/metrics/bridges?date=${dateString}&limit=200&offset=${seen.size}`);
    total ??= page?.total;
    if (page?.date !== dateString || page.complete !== true || !Number.isSafeInteger(total) ||
        page.total !== total || !Array.isArray(page.trades) || page.trades.length > 200)
      throw Error("LuckyLayer: incomplete bridge day " + dateString);

    for (const row of page.trades) {
      const src = network.get(row.chain);
      // The observed transaction for Spot or Perps is the HyperEVM handoff.
      const dst = network.get(row.to_chain === "hypercore" ? "hyperevm" : row.to_chain);
      const id = row.chain + ":" + row.tx_hash;
      if (!src || !dst || src === dst || !row.tx_hash || !row.delivery_tx || seen.has(id) ||
          !row.time.startsWith(dateString + "T") ||
          ![row.burned_usdc, row.minted_usdc].every(v => typeof v === "string" && /^[1-9]\d*$/.test(v)) ||
          BigInt(row.minted_usdc) > BigInt(row.burned_usdc))
        throw Error("LuckyLayer: invalid or duplicate bridge receipt");
      seen.add(id);
      legs[src].outgoing.push(row.burned_usdc);
      legs[dst].incoming.push(row.minted_usdc);
    }
    if (seen.size === total && page.next_offset === null) return legs;
    if (!page.trades.length || seen.size >= page.total || page.next_offset !== seen.size)
      throw Error("LuckyLayer: inconsistent bridge pagination");
  }
}

const adapter: SimpleAdapter = {
  version: 1,
  start: "2026-12-14",
  chains: [...network.values()],
  prefetch: prefetch as unknown as NonNullable<SimpleAdapter["prefetch"]>,
  fetch: async (options) => {
    const day: Day = options.preFetchedResults ?? await prefetch(options);
    const { outgoing, incoming } = day[options.chain];
    const dailyOutgoingVolume = options.createBalances();
    const dailyIncomingVolume = options.createBalances();
    for (const amount of outgoing) dailyOutgoingVolume.add(USDC, amount, { skipChain: true });
    for (const amount of incoming) dailyIncomingVolume.add(USDC, amount, { skipChain: true });
    return {
      dailyOutgoingVolume, dailyIncomingVolume,
      dailyOutgoingTxCount: outgoing.length, dailyIncomingTxCount: incoming.length,
    };
  },
  methodology: {
    OutgoingVolume: "Native USDC burned by LuckyBridge for completed transfers on the source chain, dated by source block.",
    IncomingVolume: "USDC minted after CCTP fees for confirmed deliveries, grouped by source day. HyperCore handoffs count on HyperEVM.",
    OutgoingTxCount: "Distinct successful LuckyBridge source transactions on each chain.",
    IncomingTxCount: "Completed deliveries on each destination chain including USDC fallbacks. Excludes returns to the sender.",
  },
};
export default adapter;
