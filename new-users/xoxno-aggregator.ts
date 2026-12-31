import { CHAIN } from "../helpers/chains";
import { xoxnoNewUsers } from "../helpers/xoxno";

export default xoxnoNewUsers(
  "swap",
  {
    [CHAIN.ELROND]: { start: "2025-12-23" },
    [CHAIN.STELLAR]: { start: "2026-08-28" },
  },
  "swapped through the aggregator",
);
