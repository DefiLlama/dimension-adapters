import { CHAIN } from "../helpers/chains";
import { xoxnoActiveUsers } from "../helpers/xoxno";

export default xoxnoActiveUsers(
  "swap",
  {
    [CHAIN.ELROND]: { start: "2025-12-23" },
    [CHAIN.STELLAR]: { start: "2026-08-28" },
  },
  "swapped through the aggregator",
);
