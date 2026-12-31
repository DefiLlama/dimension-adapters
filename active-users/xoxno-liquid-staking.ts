import { CHAIN } from "../helpers/chains";
import { xoxnoActiveUsers } from "../helpers/xoxno";

export default xoxnoActiveUsers(
  "liquidStaking",
  {
    [CHAIN.ELROND]: { start: "2024-07-09" },
  },
  "staked or unstaked EGLD or XOXNO",
);
