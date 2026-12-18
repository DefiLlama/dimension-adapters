import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// https://bscscan.com/address/0xc361eb6e91abd289c912bfcabc644076680659b6#code
const target = "0xc361eb6e91abd289c912bfcabc644076680659b6";
const eventAbi = "event CheckedIn(address indexed user, uint32 indexed day, uint16 currentStreak, uint16 longestStreak)";
const launch = Date.parse("2026-08-07T16:00:00Z") / 1000;
const firstBlock = 114573171; // First BSC block at the launch timestamp.

const fetch = async (options: FetchOptions) => {
  const users = new Set<string>();
  const transactions = new Set<string>();

  if (options.endTimestamp > launch) {
    const fromBlock = options.startTimestamp <= launch ? firstBlock : await options.getFromBlock();
    if (!Number.isSafeInteger(fromBlock) || fromBlock < firstBlock) throw new Error("Invalid BSC window start");
    const logs = await options.getLogs({ target, eventAbi, fromBlock, onlyArgs: false });
    for (const log of logs) {
      users.add(log.args.user.toLowerCase());
      transactions.add(log.transactionHash.toLowerCase());
    }
  }

  return { dailyActiveUsers: users.size, dailyTransactionsCount: transactions.size };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: false, // A wallet active across hours must count once per UTC day.
  fetch,
  chains: [CHAIN.BSC],
  start: "2026-08-07", // Partial activation day: 0 check-ins confirmed. First event Aug 8 UTC.
  methodology: {
    ActiveUsers: "Distinct wallets that successfully check in on DI per UTC day.",
    TransactionsCount: "Distinct transactions containing a successful DI check-in, which carries no protocol fee.",
  },
};

export default adapter;
