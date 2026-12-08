import { FetchOptions, FetchResult, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import fetchURL from "../../utils/fetchURL";

// near-intents: NEAR Intents 1Click swaps with referral "l2pass" (https://explorer.near-intents.org)
// l2pass-router: stablecoin deposits into the L2Pass Router, valued 1:1 USD (https://docs.l2pass.com/resources/contracts)
//   Ethereum 0xE4808928a6A2f8570A45aC477d634Ca080C9Ba5D, Arbitrum/Optimism 0xafCE0A8fD88217ECb39db1ec0CD0aE8B46E1b355,
//   Polygon 0xB81e2cBDf5e6649A3D138db9F7f7c2Fc06168069, Tron THePtf1m94ST39sHwm5oeVuLQyYPmUyMP6
const API = "https://l2pass.com/api/volume";


interface VolumeResponse {
  sources: { id: string; collectedAt: string }[];
  daily: { date: string; chain: string; sources: Record<string, number> }[];
}

const prefetch = async (): Promise<any> => fetchURL(API);

const fetch = async (options: FetchOptions): Promise<FetchResult> => {
  const { sources, daily }: VolumeResponse = options.preFetchedResults;
  const staleSource = sources.find((s) => Date.parse(s.collectedAt) / 1000 < options.endTimestamp);
  if (staleSource) throw new Error(`L2Pass ${staleSource.id} data not collected past ${options.dateString} yet`);

  const row = daily.find((r) => r.chain === options.chain && r.date === options.dateString);
  const dailyBridgeVolume = options.createBalances();
  for (const [_, usd] of Object.entries(row?.sources ?? {})) {
    dailyBridgeVolume.addUSDValue(usd);
  }
  return { dailyBridgeVolume };
};

const methodology = {
  BridgeVolume:
    "USD value of completed cross-chain swaps placed through L2Pass, attributed to the origin chain on the UTC day of deposit. Includes swaps routed through NEAR Intents (referral l2pass) and transfers through the L2Pass Router contracts. Refunded and failed swaps are excluded.",
};


const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  prefetch,
  chains: [
    CHAIN.TRON, CHAIN.ETHEREUM, CHAIN.OPTIMISM, CHAIN.ARBITRUM, CHAIN.BSC,
    CHAIN.POLYGON, CHAIN.SOLANA, CHAIN.TON, CHAIN.BASE,
  ],
  start: "2025-10-29",
  methodology,
};

export default adapter;
