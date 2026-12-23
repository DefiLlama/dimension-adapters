import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { chainConfig, fetchEvm } from "../fees/speculate";

// Players only pay on Elysium and Base; the Solana leg of the fees adapter carries costs, not sales.
const fetch = async (options: FetchOptions) => ({ dailyVolume: (await fetchEvm(options)).dailyVolume });

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  doublecounted: true, // packs are Beezie claw plays, already in Beezie's volume
  fetch,
  adapter: {
    [CHAIN.ELYSIUM]: { start: chainConfig[CHAIN.ELYSIUM].start },
    [CHAIN.BASE]: { start: chainConfig[CHAIN.BASE].start },
  },
  methodology: {
    Volume: "USDC players pay for card packs, paid spins and shipping on claimed cards, on Elysium and through card payments settled in USDC on Base.",
  },
};

export default adapter;
