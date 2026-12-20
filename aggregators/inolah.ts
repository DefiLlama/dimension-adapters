import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { fetchTransfersFromLIFIAPI } from "../helpers/aggregators/lifi";
import { CHAIN } from "../helpers/chains";

// INOLAH's LI.FI integrator ids; fees are in fees/inolah.ts
const INTEGRATORS = ["inolah", "InoSwap.org"];

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const transfers = await fetchTransfersFromLIFIAPI(options.startTimestamp, options.endTimestamp, INTEGRATORS, options.chain);

  for (const { sending, receiving, substatus } of transfers) {
    // same-chain swaps only; a refunded bridge reports its source chain as receiving chain
    if (receiving.chainId !== sending.chainId || substatus === "REFUNDED") continue;
    dailyVolume.addUSDValue(Number(sending.amountUSD));
  }

  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: {
    [CHAIN.CRONOS]: { start: "2026-12-11" },
    [CHAIN.ETHEREUM]: { start: "2026-12-18" }, // first swap routed on Ethereum, 18:16 UTC
    [CHAIN.SOLANA]: { start: "2026-12-19" }, // first swap routed on Solana, by Radar
    [CHAIN.BASE]: { start: "2026-12-20" },
    [CHAIN.BSC]: { start: "2026-12-20" },
    [CHAIN.ROBINHOOD]: { start: "2026-12-20" },
  },
  doublecounted: true, // swaps are executed by LI.FI, which is listed itself
  methodology: {
    Volume: "USD value of same-chain swaps made in INOLAH and routed through LI.FI.",
  },
};

export default adapter;
