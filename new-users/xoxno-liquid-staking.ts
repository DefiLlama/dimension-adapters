import { CHAIN } from "../helpers/chains";
import { xoxnoNewUsers } from "../helpers/xoxno";

export default xoxnoNewUsers(
  "liquidStaking",
  {
    [CHAIN.ELROND]: { start: "2024-07-09" },
  },
  "staked or unstaked EGLD or XOXNO",
);
