import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { fetchTransfersFromLIFIAPI } from "../../helpers/aggregators/lifi";
import { CHAIN } from "../../helpers/chains";

// APEX DEX routes same-chain swaps through LI.FI with this integrator string.
const INTEGRATORS = ["apex-swap"];

const chainConfig: Record<string, { chainId: number; start: string }> = {
  [CHAIN.CRONOS]: { chainId: 25, start: "2026-11-06" },
  [CHAIN.BASE]: { chainId: 8453, start: "2026-11-10" },
  [CHAIN.BSC]: { chainId: 56, start: "2026-11-12" },
  [CHAIN.ROBINHOOD]: { chainId: 4663, start: "2026-11-12" },
  [CHAIN.ARBITRUM]: { chainId: 42161, start: "2026-11-13" },
  // no same-chain apex-swap transfer yet
  // [CHAIN.ETHEREUM]: { chainId: 1, start: "2026-11-26" },
  // [CHAIN.AVAX]: { chainId: 43114, start: "2026-11-26" },
  // [CHAIN.POLYGON]: { chainId: 137, start: "2026-11-26" },
};

const fetch = async (options: FetchOptions) => {
  const { chainId } = chainConfig[options.chain];
  const transfers = await fetchTransfersFromLIFIAPI(options.startTimestamp, options.endTimestamp, INTEGRATORS);
  const dailyVolume = transfers
    .filter((tx) => tx.sending.chainId === chainId && tx.receiving.chainId === chainId)
    .reduce((sum, tx) => sum + (Number(tx.sending.amountUSD) || 0), 0);
  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  doublecounted: true, // lifi
  methodology: {
    Volume: "USD value of completed same-chain swaps routed through LI.FI with integrator apex-swap, from the LI.FI analytics API (sending.amountUSD).",
  },
};

export default adapter;
