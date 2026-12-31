import { FetchOptions, ProtocolType, SimpleAdapter } from "../adapters/types";
import { fetchMantraTransactions, MANTRA_START } from "../fees/mantra/metrics";
import { CHAIN } from "../helpers/chains";

const fetch = async ({ startTimestamp, endTimestamp }: FetchOptions) => {
  const { users, nativeCount, evmTransactions } = await fetchMantraTransactions(startTimestamp, endTimestamp);
  return {
    dailyActiveUsers: users.size,
    dailyTransactionsCount: nativeCount + evmTransactions.length,
  };
};

const adapter: SimpleAdapter = {
  version: 1, // unique wallets per day cannot be summed from hourly counts
  fetch,
  chains: [CHAIN.MANTRA],
  protocolType: ProtocolType.CHAIN,
  start: MANTRA_START,
  methodology: {
    ActiveUsers: "Unique wallets that signed at least one Cosmos SDK or EVM transaction on MANTRA during the day.",
    TransactionsCount: "Cosmos SDK and EVM transactions included on MANTRA during the day, including reverted ones.",
  },
};

export default adapter;
