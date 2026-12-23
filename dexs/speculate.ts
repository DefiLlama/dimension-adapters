import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { chainConfig, fetchEvm } from "../fees/speculate";

// Pack and spin purchases, listed as volume like the other gacha adapters here (dexs/beezie.ts, dexs/gacha-tcg, dexs/jupiter-gacha).
const fetch = async (options: FetchOptions) => ({ dailyVolume: (await fetchEvm(options)).dailyVolume });

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  doublecounted: true, // packs are Beezie claw plays, already in Beezie's volume
  fetch,
  // starts come from the fees adapter's chainConfig; its Solana entry is left out because players only pay
  // on Elysium and Base (the Solana leg carries card costs, not sales)
  adapter: {
    [CHAIN.ELYSIUM]: { start: chainConfig[CHAIN.ELYSIUM].start },
    [CHAIN.BASE]: { start: chainConfig[CHAIN.BASE].start },
  },
  methodology: {
    Volume: "USDC players pay for card packs, paid spins and shipping on claimed cards, on Elysium and through card payments settled in USDC on Base.",
  },
};

export default adapter;
