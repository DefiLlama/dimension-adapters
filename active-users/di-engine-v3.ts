import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// https://bscscan.com/address/0x9d0974d294155947af8e4707b79e9107982d1c48#code
const target = "0x9d0974d294155947af8e4707b79e9107982d1c48";
const eventAbi = "event TaskSubmitted(bytes32 indexed orderRef, address indexed payer, bytes32 indexed attemptRef, bytes32 quoteDigest, bytes32 intentCommitment, bytes32 termsHash, uint256 feeWei, uint64 completeBy)";

const fetch = async (options: FetchOptions) => {
  const treasury = (await options.toApi.call({ target, abi: "address:treasury" })).toLowerCase();
  const logs = await options.getLogs({ target, eventAbi, onlyArgs: false });
  const paid = logs.filter((log) => log.args.payer.toLowerCase() !== treasury);
  return {
    dailyActiveUsers: new Set(paid.map((log) => log.args.payer)).size,
    dailyTransactionsCount: new Set(paid.map((log) => log.transactionHash)).size,
  };
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.BSC],
  start: "2026-12-17",
  methodology: {
    ActiveUsers: "Distinct wallets paying BNB to submit DI Engine V3 tasks per UTC day, excluding the protocol treasury.",
    TransactionsCount: "Distinct transactions with at least one paid DI Engine V3 task submission, excluding the protocol treasury.",
  },
};

export default adapter;
