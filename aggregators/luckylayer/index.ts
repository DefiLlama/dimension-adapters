import type { SimpleAdapter } from "../../adapters/types";
import { source, totals } from "./api";

const adapter: SimpleAdapter = {
  ...source(),
  methodology: {
    Volume: "Priced same-chain input in USD including fees. Excludes bridges. Early EVM coverage omits builds without rolls.",
  },
  fetch: async (options) => {
    const { volume } = await totals(options);
    return { dailyVolume: volume };
  },
};
export default adapter;
