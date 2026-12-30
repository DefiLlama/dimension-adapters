import { FetchOptions, ProtocolType, SimpleAdapter } from "../adapters/types";
import { queryChainTransactions } from "../helpers/indexer";
import { CHAIN } from "../helpers/chains";

const fetch = async (options: FetchOptions) => {
  const { new_users } = await queryChainTransactions(options, 'uniqExact(from_address) AS new_users', { where: 'nonce = 0' });

  return {
    dailyNewUsers: new_users,
  };
};

const adapter: SimpleAdapter = {
  version: 1, // distinct users can't be summed across hourly runs
  fetch,
  chains: [CHAIN.OP_BNB],
  protocolType: ProtocolType.CHAIN,
  start: "2023-08-11",
};

export default adapter;
