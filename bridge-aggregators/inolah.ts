import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { fetchTransfersFromLIFIAPI } from "../helpers/aggregators/lifi";
import { CHAIN } from "../helpers/chains";

// INOLAH's LI.FI integrator ids; fees are in fees/inolah.ts
const INTEGRATORS = ["inolah", "InoSwap.org"];

const fetch = async (options: FetchOptions) => {
  const dailyBridgeVolume = options.createBalances();
  const transfers = await fetchTransfersFromLIFIAPI(options.startTimestamp, options.endTimestamp, INTEGRATORS, options.chain);

  for (const { sending, receiving } of transfers) {
    // cross-chain only; a refunded bridge reports its source chain as receiving chain, so it is skipped too
    if (receiving.chainId === sending.chainId) continue;
    dailyBridgeVolume.addUSDValue(Number(sending.amountUSD));
  }

  return { dailyBridgeVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: {
    [CHAIN.CRONOS]: { start: "2026-12-11" },
    // INOLAH started routing on Ethereum on 2026-12-18; no cross-chain transfer has left it
    // yet, but swaps do, so the source chain is covered here too.
    [CHAIN.ETHEREUM]: { start: "2026-12-18" },
    [CHAIN.SOLANA]: { start: "2026-12-19" }, // first swap routed on Solana, by Radar
    [CHAIN.BASE]: { start: "2026-12-20" },
    [CHAIN.BSC]: { start: "2026-12-20" },
    [CHAIN.ROBINHOOD]: { start: "2026-12-20" },
  },
  doublecounted: true, // transfers are executed by LI.FI, which is listed itself
  methodology: {
    BridgeVolume: "USD value sent in cross-chain transfers made in INOLAH and routed through LI.FI, counted on the sending chain.",
  },
};

export default adapter;
