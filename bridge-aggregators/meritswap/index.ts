import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { httpGet } from "../../utils/fetchURL";

// MeritSwap (https://meritswap.com) - non-custodial swap interface that shows cross-chain routes side by side and opens
// the swap on the route the user picks. It has no contracts and adds no fee. Volume, by the chain the user sent from:
//
// - THORChain swaps: Midgard, swaps whose memo names MeritSwap's THORName "merit" as zero-fee affiliate (":merit:0"),
//   valued at the input asset's price at swap time. Swaps whose memo was too long for the tag are not counted.
// - Every other route: MeritSwap's public swap ledger (https://meritswap.com/api/ledger?date=YYYY-MM-DD), which lists each
//   completed swap with its on-chain transactions and an explorer link. The adapter sums the listed swaps itself.
//
// Private swaps (Houdini) are never published, so they are not counted.

const LEDGER = "https://meritswap.com/api/ledger";
const MIDGARD = "https://gateway.liquify.com/chain/thorchain_midgard/v2";
const THORNAME = "merit"; // registered on THORChain, owner thor1fe03md8rdmgh5073z75k6fxf0jr7q0jm5ay9z8
const headers = { "x-client-id": "defillama" };

// Chains with MeritSwap volume so far. A listed swap sent from any other chain makes the run fail (see prefetch), so a
// new chain is added instead of its volume being dropped.
const chains: string[] = [
  CHAIN.BITCOIN, CHAIN.ETHEREUM, CHAIN.BSC, CHAIN.BITCOIN_CASH, CHAIN.DOGE, CHAIN.RIPPLE, CHAIN.TRON, CHAIN.AVAX,
  CHAIN.LITECOIN, CHAIN.SOLANA, CHAIN.ZEC, CHAIN.COSMOS, CHAIN.BASE, CHAIN.ARBITRUM, CHAIN.ROBINHOOD, CHAIN.HYPERLIQUID,
  CHAIN.DASH, CHAIN.CARDANO, CHAIN.THORCHAIN,
];

const isUsd = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;

type LedgerSwap = { time: string; route: string; from: { chain: string }; usd: number; inTx: string };

// The day's listed swaps (THORChain swaps excluded: they are read from Midgard), summed by sending chain. Anything that
// doesn't add up throws, so a wrong day is never stored.
const prefetch = async (options: FetchOptions) => {
  const date = options.dateString;
  const record = await httpGet(`${LEDGER}?date=${date}`);
  if (record?.date !== date || record.final !== true || !Array.isArray(record.swaps) || record.count !== record.swaps.length)
    throw new Error(`meritswap: unexpected ledger response for ${date}`);
  const byChain: Record<string, number> = {};
  for (const swap of record.swaps as LedgerSwap[]) {
    const chain = swap?.from?.chain;
    if (!isUsd(swap?.usd) || typeof swap.inTx !== "string" || !swap.inTx || typeof swap.time !== "string" || !swap.time.startsWith(date))
      throw new Error(`meritswap: invalid ledger entry on ${date}`);
    if (swap.route === "thorchain") continue;
    if (!chains.includes(chain)) throw new Error(`meritswap: swap from unlisted chain ${chain} on ${date}`);
    byChain[chain] = (byChain[chain] || 0) + swap.usd;
  }
  return byChain;
};

type Coin = { asset: string; amount: string };
type SwapAction = {
  date: string; // nanoseconds
  status: string;
  in: { coins: Coin[] }[];
  metadata: { swap: { inPriceUSD: string; streamingSwapMeta?: { inCoin: Coin } } };
};

// Midgard pages backwards in time: the first page holds the newest swaps before `timestamp`, nextPageToken continues to
// older ones (it cannot be combined with a time filter).
async function getThorSwaps(start: number, end: number): Promise<SwapAction[]> {
  const swaps: SwapAction[] = [];
  let pageToken = "";
  while (true) {
    const query = pageToken ? `nextPageToken=${pageToken}` : `timestamp=${end}`;
    const { actions, meta } = await httpGet(`${MIDGARD}/actions?type=swap&affiliate=${THORNAME}&limit=50&${query}`, { headers });
    for (const action of actions as SwapAction[]) {
      const time = Number(action.date) / 1e9;
      if (time >= end) continue;
      if (time < start) return swaps;
      swaps.push(action);
    }
    if (!meta?.nextPageToken || !actions.length) return swaps;
    pageToken = meta.nextPageToken;
  }
}

const fetch = async (options: FetchOptions) => {
  const dailyBridgeVolume = options.createBalances();
  dailyBridgeVolume.addUSDValue(options.preFetchedResults[options.chain] ?? 0);
  if (options.chain !== CHAIN.THORCHAIN) return { dailyBridgeVolume };

  // a window Midgard has not indexed to the end yet would be stored short, throw so it is retried
  const { lastCommitted } = await httpGet(`${MIDGARD}/health`, { headers });
  if (!(lastCommitted?.timestamp >= options.endTimestamp))
    throw new Error(`meritswap: Midgard indexed up to ${lastCommitted?.timestamp}, window ends ${options.endTimestamp}`);
  for (const swap of await getThorSwaps(options.startTimestamp, options.endTimestamp)) {
    const { inPriceUSD, streamingSwapMeta } = swap.metadata.swap;
    const price = Number(inPriceUSD);
    if (!Number.isFinite(price)) throw new Error(`meritswap: THORChain swap at ${swap.date} has no inPriceUSD`);
    // a swap still streaming has not executed in full yet, throw so the day is retried once it has finished
    if (swap.status !== "success") throw new Error(`meritswap: THORChain swap at ${swap.date} is ${swap.status}`);
    // a finished streaming swap can execute less than the deposit (the rest is refunded), inCoin is what was swapped
    const coins = streamingSwapMeta?.inCoin ? [streamingSwapMeta.inCoin] : swap.in.flatMap((i) => i.coins);
    for (const coin of coins) dailyBridgeVolume.addUSDValue(Number(coin.amount) / 1e8 * price); // THORChain reports every asset in 1e8 units
  }
  return { dailyBridgeVolume };
};

// version 1: the ledger answers per UTC day (it marks a day final only once it has ended).
const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  prefetch,
  chains,
  start: "2026-11-30",
  doublecounted: true,
  methodology: {
    BridgeVolume: "USD value of completed swaps routed through MeritSwap, by the chain the user sent from. THORChain swaps are read from Midgard (affiliate \"merit\"); all other routes come from MeritSwap's public swap ledger (meritswap.com/api/ledger), which links each swap to its on-chain transaction. Private swaps are not published or counted. MeritSwap adds no fee.",
  },
};

export default adapter;
