import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// https://bscscan.com/address/0xc361eb6e91abd289c912bfcabc644076680659b6#code
const target = "0xc361eb6e91abd289c912bfcabc644076680659b6";
const eventAbi = "event CheckedIn(address indexed user, uint32 indexed day, uint16 currentStreak, uint16 longestStreak)";

const fetch = async (options: FetchOptions) => {
  const logs = await options.getLogs({ target, eventAbi, onlyArgs: false });
  return {
    dailyActiveUsers: new Set(logs.map((log) => log.args.user)).size,
    dailyTransactionsCount: new Set(logs.map((log) => log.transactionHash)).size,
  };
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.BSC],
  start: "2026-08-08",
  methodology: {
    ActiveUsers: "Distinct wallets that check in on DI per UTC day.",
    TransactionsCount: "Distinct transactions containing a DI check-in, which carries no protocol fee.",
  },
};

export default adapter;
