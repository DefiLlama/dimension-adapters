import { CHAIN } from "../helpers/chains";
import { xoxnoActiveUsers } from "../helpers/xoxno";

export default xoxnoActiveUsers(
  "marketplace",
  {
    [CHAIN.ELROND]: { start: "2021-12-18" },
  },
  "listed, bought, sold or made an offer on an NFT",
);
