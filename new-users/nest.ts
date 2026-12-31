import { SimpleAdapter, FetchOptions } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { queryChainTransactions } from "../helpers/indexer";

const ADDRESSES = [
  '0x2f2Ae07e3cc3391A2E27825652BA8DcdD5412074', // VotingEscrow
  '0x566bdc5444fd5fe5d93ec379Bd66eC861ddbA901', // Voter
  '0xaA26B8e5Cadd04430c32787eCC3AA325e99681e9', // Swap Router
]

const ADDRESS_LIST = ADDRESSES.map((a) => `'${a.toLowerCase()}'`).join(', ')
const START = '2025-10-30'
const START_TIMESTAMP = Math.floor(Date.parse(`${START}T00:00:00Z`) / 1000)

const fetch = async (options: FetchOptions) => {
  const { new_users } = await queryChainTransactions(options, 'uniqExact(from_address) AS new_users', {
    where: `to_address IN (${ADDRESS_LIST}) AND from_address NOT IN (
      SELECT from_address
      FROM evm_indexer.transactions
      WHERE chain = ${Number(options.api.chainId)}
        AND timestamp >= toDateTime(${START_TIMESTAMP})
        AND timestamp < toDateTime(${options.startTimestamp})
        AND to_address IN (${ADDRESS_LIST})
    )`,
  });

  return {
    dailyNewUsers: new_users,
  }
}

const adapter: SimpleAdapter = {
  version: 1, // distinct users can't be summed across hourly runs
  fetch,
  chains: [CHAIN.HYPERLIQUID],
  start: START,
};

export default adapter;
