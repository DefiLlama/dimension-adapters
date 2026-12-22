import ADDRESSES from "../helpers/coreAssets.json";
import type { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { httpGet } from "../utils/fetchURL";

// LuckyBridge settles USDC over CCTP. The daily receipt feed joins the EVM and
// Solana deployments across upgrades, including fallback payouts and HyperCore
// handoffs. Only settled transfers matched to LuckyLayer builds appear here.
// Both observed legs are grouped by the UTC day of the source transaction.
// Participants are validated by the signed route and build matching upstream.
// Public receipts expose transaction IDs instead of user addresses.
// EVM source LuckyBridge -> destination receiver, oldest first:
// 0x88a04f3d05f7b8c53a14a831333740e3c6738576 -> 0xaa90fcdd1c3bccbbfd58c88c177b23fafd294f3e (Base and Arbitrum)
// 0x136c1d8656a2439d3b96303cd458ef19ca22bbe1 -> 0x29d9ba7b7a6f998ac657c2e112713b6e7490ac5b
// 0xcb49f776b22a483da7ce07e654d7deb6c58d1698 -> 0x56308a4d969d2c05b8d6ceda55c9ec2b35a2183e
// Solana program: 8SqqeJJWufK51BrRXDoVgctMZcCXP1x3GiJssYfHD4ZN.
// Match CCTP burns to successful mints by message nonce, not transfer amount.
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
  // Bound stalled feeds and stop on unexpectedly large days rather than truncate.
  const deadline = Date.now() + 30_000;
  for (let i = 0; i < 50; i++) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw Error("LuckyLayer: receipt deadline exceeded");
    const config = { timeout: Math.min(8_000, remaining), maxContentLength: 1_048_576, signal: AbortSignal.timeout(remaining) };
    const page = await httpGet(`https://api.luckylayer.io/metrics/bridges?date=${dateString}&limit=200&offset=${seen.size}`, config);
    total ??= page?.total;
    if (page?.date !== dateString || page.complete !== true || !Number.isSafeInteger(total) ||
        page.total > 10_000 || page.total !== total || !Array.isArray(page.trades) || page.trades.length > 200)
      throw Error("LuckyLayer: incomplete bridge day " + dateString);

    for (const row of page.trades) {
      if (typeof row?.time !== "string" || !row.time.startsWith(dateString + "T") || !Number.isFinite(Date.parse(row.time)))
        throw Error("LuckyLayer: invalid bridge timestamp for " + dateString);
      const src = network.get(row.chain);
      // The observed transaction for Spot or Perps is the HyperEVM handoff.
      const dst = network.get(row.to_chain === "hypercore" ? "hyperevm" : row.to_chain);
      const id = row.chain + ":" + row.tx_hash;
      if (!src || !dst || src === dst || !row.tx_hash || !row.delivery_tx || seen.has(id) ||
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
  throw Error("LuckyLayer: too many receipt pages");
}

const adapter: SimpleAdapter = {
  // The API releases a complete UTC day at once and has no intraday endpoint.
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
