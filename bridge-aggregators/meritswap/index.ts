import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { httpGet } from "../../utils/fetchURL";

// MeritSwap (https://meritswap.com) - non-custodial swap interface that asks eight cross-chain routes for a price,
// shows them side by side and opens the swap on the route the user picks. MeritSwap has no contracts and adds no fee,
// so only the routes that carry a MeritSwap tag in their own data are counted:
//
// - THORChain: MeritSwap adds its THORName "merit" to the swap memo as a zero-fee affiliate (":merit:0"). Read straight
//   from THORChain's Midgard (swaps with affiliate=merit), valued at the input asset's price at swap time, under the
//   thorchain chain. The tag is left out when the memo would not fit the source chain's limit; those swaps are not counted.
// - NEAR Intents: every 1Click swap MeritSwap opens carries the referral "merit", so each one can be checked in the
//   NEAR Intents explorer (https://explorer.near-intents.org, referral filter). The 1Click API that filters by referral
//   needs a partner key, so the daily totals come from MeritSwap's record of its own NEAR Intents swaps:
//   https://meritswap.com/api/volume?date=YYYY-MM-DD&source=near (completed swaps only, at the USD value the route
//   reported, once per on-chain swap), by the chain the user sent from.
//
// Not counted: Relay, BOB Gateway, Layerswap, Chainflip, Maya and Houdini (private) swaps, which carry no MeritSwap tag
// a third party can check.

const MERITSWAP_API = "https://meritswap.com/api/volume";
const MIDGARD = "https://gateway.liquify.com/chain/thorchain_midgard/v2";
const THORNAME = "merit"; // registered on THORChain, owner thor1fe03md8rdmgh5073z75k6fxf0jr7q0jm5ay9z8
const START = "2026-11-30"; // first completed swap
const headers = { "x-client-id": "defillama" };

// Chains MeritSwap's NEAR Intents swaps have been sent from so far. A day with volume from a chain not listed here makes
// the run fail (see prefetch), so a new chain is added instead of being missed.
const NEAR_CHAINS: string[] = [CHAIN.ETHEREUM, CHAIN.BITCOIN, CHAIN.TRON];
const chains = [...NEAR_CHAINS, CHAIN.THORCHAIN];

const isUsd = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;

// MeritSwap's NEAR Intents total for the day. Anything that doesn't add up throws, so a wrong day is never stored.
const prefetch = async (options: FetchOptions) => {
  const date = options.dateString;
  const record = await httpGet(`${MERITSWAP_API}?date=${date}&source=near`);
  const byChain = record?.chains;
  if (record?.date !== date || record.source !== "near" || record.final !== true || !isUsd(record.volumeUsd)
    || !byChain || typeof byChain !== "object" || Array.isArray(byChain))
    throw new Error(`meritswap: unexpected response for ${date}`);
  let sum = 0;
  for (const [chain, usd] of Object.entries(byChain)) {
    if (!isUsd(usd)) throw new Error(`meritswap: invalid volume for ${chain} on ${date}`);
    if (!NEAR_CHAINS.includes(chain)) throw new Error(`meritswap: volume from unlisted chain ${chain} on ${date}`);
    sum += usd;
  }
  // the source rounds each chain to cents, so allow one cent of rounding per chain
  if (Math.abs(sum - record.volumeUsd) > 0.01 * Object.keys(byChain).length + 1e-9)
    throw new Error(`meritswap: chain values ${sum} do not add up to ${record.volumeUsd} on ${date}`);
  return record;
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
  if (options.chain !== CHAIN.THORCHAIN) {
    dailyBridgeVolume.addUSDValue(options.preFetchedResults.chains[options.chain] ?? 0);
    return { dailyBridgeVolume };
  }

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

// version 1: the NEAR Intents part comes from an API that answers per UTC day (it marks a day final only once it has ended).
const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  prefetch,
  chains,
  start: START,
  doublecounted: true,
  methodology: {
    BridgeVolume: "USD value of MeritSwap swaps that carry a MeritSwap tag on the route itself. THORChain: swaps whose memo names MeritSwap's THORName \"merit\" as affiliate (zero fee), read from Midgard and valued at the input asset's price at swap time. NEAR Intents: 1Click swaps with the referral \"merit\" (checkable in the NEAR Intents explorer), from MeritSwap's daily record of completed swaps at the USD value the route reported, by the chain the user sent from. Swaps through routes without a checkable MeritSwap tag (Relay, BOB Gateway, Layerswap, Chainflip, Maya, Houdini) are not counted. MeritSwap adds no fee.",
  },
};

export default adapter;
