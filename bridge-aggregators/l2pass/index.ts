import { FetchOptions, FetchResult, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import fetchURL from "../../utils/fetchURL";

// L2Pass: cross-chain swaps (public and private) and Swap API. https://l2pass.com, docs: https://docs.l2pass.com
// Public, keyless endpoint with daily USD volume per origin chain across all L2Pass routes.
// Same approach as bridge-aggregators/stableflow (also a NEAR Intents front end).
const API = "https://l2pass.com/api/volume";

// Sources in the endpoint (`sources` field of each row):
// - near-intents: swaps placed through NEAR Intents 1Click with referral "l2pass", status SUCCESS only,
//   checkable in https://explorer.near-intents.org (filter by referral l2pass). Deposits go to one-time
//   1Click deposit addresses, so there is no L2Pass contract to read logs from.
// - l2pass-router: USDT0/USDT/USDC deposits from EOAs into the L2Pass Router contracts
//   (https://docs.l2pass.com/resources/contracts), one deposit per transaction, valued 1:1 in USD:
//   Ethereum 0xE4808928a6A2f8570A45aC477d634Ca080C9Ba5D, Arbitrum/Optimism 0xafCE0A8fD88217ECb39db1ec0CD0aE8B46E1b355,
//   Polygon 0xB81e2cBDf5e6649A3D138db9F7f7c2Fc06168069, Tron THePtf1m94ST39sHwm5oeVuLQyYPmUyMP6.
const LABELS: Record<string, string> = {
  "near-intents": "NEAR Intents Swaps",
  "l2pass-router": "L2Pass Router Transfers",
};
const OTHER_LABEL = "Other Routes";

interface Row {
  date: string; // YYYY-MM-DD, UTC day of deposit
  chain: string; // DefiLlama chain key of the origin chain
  volumeUsd: number;
  txs: number;
  sources: Record<string, number>; // USD volume per source
  partial?: boolean; // set on the current UTC day only
}

const prefetch = async () => (await fetchURL(API)).daily as Row[];

const fetch = async (options: FetchOptions): Promise<FetchResult> => {
  const rows: Row[] = options.preFetchedResults;
  const row = rows.find((r) => r.chain === options.chain && r.date === options.dateString && !r.partial);
  const dailyBridgeVolume = options.createBalances();
  for (const [source, usd] of Object.entries(row?.sources ?? {})) {
    dailyBridgeVolume.addUSDValue(usd, LABELS[source] ?? OTHER_LABEL);
  }
  return { dailyBridgeVolume };
};

const methodology = {
  BridgeVolume:
    "USD value of completed cross-chain swaps placed through L2Pass, attributed to the origin chain on the UTC day of deposit. Includes swaps routed through NEAR Intents (referral l2pass) and transfers through the L2Pass Router contracts. Refunded and failed swaps are excluded.",
};

const breakdownMethodology = {
  BridgeVolume: {
    [LABELS["near-intents"]]: "Completed (SUCCESS) NEAR Intents 1Click swaps with referral l2pass, valued at the USD amount deposited on the origin chain.",
    [LABELS["l2pass-router"]]: "Stablecoin deposits from user wallets into the L2Pass Router contracts on the origin chain, valued 1:1 in USD.",
    [OTHER_LABEL]: "Volume from L2Pass routes added to the endpoint after this adapter was written.",
  },
};

const adapter: SimpleAdapter = {
  version: 1, // external API that returns daily aggregates only
  fetch,
  prefetch,
  chains: [
    CHAIN.TRON, CHAIN.ETHEREUM, CHAIN.OPTIMISM, CHAIN.ARBITRUM, CHAIN.BSC,
    CHAIN.POLYGON, CHAIN.SOLANA, CHAIN.TON, CHAIN.BASE,
  ],
  start: "2025-10-29", // first L2Pass swap with referral l2pass in NEAR Intents Explorer
  methodology,
  breakdownMethodology,
};

export default adapter;
