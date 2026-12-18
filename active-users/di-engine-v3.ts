import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// https://bscscan.com/address/0x9d0974d294155947af8e4707b79e9107982d1c48#code
const target = "0x9d0974d294155947af8e4707b79e9107982d1c48";
const eventAbi = "event TaskSubmitted(bytes32 indexed orderRef, address indexed payer, bytes32 indexed attemptRef, bytes32 quoteDigest, bytes32 intentCommitment, bytes32 termsHash, uint256 feeWei, uint64 completeBy)";
const launch = Date.parse("2026-12-17T08:00:00Z") / 1000;
const firstBlock = 139837482; // First BSC block at the launch timestamp.

const fetch = async (options: FetchOptions) => {
  const users = new Set<string>();
  const transactions = new Set<string>();

  if (options.endTimestamp > launch) {
    const fromBlock = options.startTimestamp <= launch ? firstBlock : await options.getFromBlock();
    if (!Number.isSafeInteger(fromBlock) || fromBlock < firstBlock) throw new Error("Invalid BSC window start");
    // TaskEntryV3 sets treasury once at deployment as an immutable address.
    const treasury = await options.toApi.call({ target, abi: "address:treasury" });
    if (typeof treasury !== "string" || !/^0x[0-9a-f]{40}$/i.test(treasury) || /^0x0{40}$/i.test(treasury))
      throw new Error("Invalid DI Engine treasury");
    const recipient = treasury.toLowerCase();
    const logs = await options.getLogs({ target, eventAbi, fromBlock, onlyArgs: false });
    for (const log of logs) {
      const payer = log.args.payer.toLowerCase();
      if (payer === recipient || BigInt(log.args.feeWei) === 0n) continue;
      users.add(payer);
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
  start: "2026-12-17",
  methodology: {
    ActiveUsers: "Distinct wallets paying a positive BNB fee to submit DI Engine V3 tasks per UTC day, excluding treasury self-payments.",
    TransactionsCount: "Distinct transactions with at least one paid DI Engine V3 task submission, excluding treasury self-payments and report anchoring.",
  },
};

export default adapter;
