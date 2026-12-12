import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { httpGet } from "../../utils/fetchURL";

// MeritSwap (https://meritswap.com) - non-custodial swap interface that asks eight cross-chain routes for a price
// (THORChain, Maya, NEAR Intents, Chainflip, Relay, BOB Gateway, Layerswap, and Houdini for private swaps), shows them
// side by side and opens the swap on the route the user picks. MeritSwap adds no fee and has no contracts: the user pays
// the route's own deposit address or contract, so no single on-chain event covers MeritSwap's volume.
//
// Volume is read from MeritSwap's own swap record, the same data as https://meritswap.com/analytics:
// https://meritswap.com/api/volume?date=YYYY-MM-DD returns one UTC day's completed volume in USD by the chain the user
// sent from. A swap is counted only once the route's own status API reports it completed, valued at the USD amount
// the route reported (never a value from the browser), and only once per on-chain swap (records tied to the same order
// id or input transaction are dropped as duplicates). Private swaps through Houdini are included and appear under the
// chain they were sent from. The routes are tracked by DefiLlama themselves, so this volume is double counted.

const MERITSWAP_API = "https://meritswap.com/api/volume";
const START = "2026-11-30"; // first completed swap

const chains = [
  CHAIN.BITCOIN, CHAIN.ETHEREUM, CHAIN.BSC, CHAIN.AVAX, CHAIN.BASE, CHAIN.ARBITRUM, CHAIN.SOLANA, CHAIN.TRON,
  CHAIN.LITECOIN, CHAIN.DOGE, CHAIN.BITCOIN_CASH, CHAIN.ZEC, CHAIN.MONERO, CHAIN.RIPPLE, CHAIN.COSMOS,
  CHAIN.THORCHAIN, CHAIN.DASH, CHAIN.CARDANO, CHAIN.ROBINHOOD, CHAIN.HYPERLIQUID, CHAIN.MAYA,
];

const isUsd = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;

// One request per day for every chain. A wrong day or a malformed answer throws, so a bad day is never stored:
// chains must be a plain object, and every value in it a finite, non-negative USD number. A chain missing from the
// object had no volume that day.
const prefetch = async (options: FetchOptions) => {
  const date = options.dateString;
  const record = await httpGet(`${MERITSWAP_API}?date=${date}`);
  const chainVolumes = record?.chains;
  if (record?.date !== date || !isUsd(record.volumeUsd) || !chainVolumes || typeof chainVolumes !== "object" || Array.isArray(chainVolumes))
    throw new Error(`meritswap: unexpected response for ${date}`);
  for (const [chain, usd] of Object.entries(chainVolumes))
    if (!isUsd(usd)) throw new Error(`meritswap: invalid volume for ${chain} on ${date}`);
  return record;
};

const fetch = async (options: FetchOptions) => {
  const dailyBridgeVolume = options.createBalances();
  dailyBridgeVolume.addUSDValue(options.preFetchedResults.chains[options.chain] ?? 0);
  return { dailyBridgeVolume };
};

// version 1: the source only returns finished UTC days, one aggregate per day.
const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  prefetch,
  chains,
  start: START,
  doublecounted: true,
  methodology: {
    BridgeVolume: "USD value of swaps opened on MeritSwap that the route itself (THORChain, Maya, NEAR Intents, Chainflip, Relay, BOB Gateway, Layerswap or Houdini) reported as completed, valued at the amount the route reported and counted once per on-chain swap, by the chain the user sent from. From MeritSwap's public daily record (https://meritswap.com/api/volume), the same data as https://meritswap.com/analytics. MeritSwap adds no fee.",
  },
};

export default adapter;
