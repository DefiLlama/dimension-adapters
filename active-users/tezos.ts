import { FetchOptions, ProtocolType, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { httpGet } from "../utils/fetchURL";

const TRANSACTIONS_API = "https://api.tzkt.io/v1/operations/transactions";
const ONE_DAY = 24 * 60 * 60;
const PAGE_SIZE = 10_000;

const toIso = (timestamp: number) => new Date(timestamp * 1000).toISOString();

async function countUniqueSenders(dayFilter: string) {
  const senders = new Set<string>();
  let lastId = 0;

  while (true) {
    // initiator is only set on internal calls, whose sender is a contract
    const transactions = await httpGet(
      `${TRANSACTIONS_API}?${dayFilter}&initiator.null=true&select=id,sender&limit=${PAGE_SIZE}&offset.cr=${lastId}`
    );
    transactions.forEach(({ sender }: any) => senders.add(sender.address));

    if (transactions.length < PAGE_SIZE) return senders.size;
    lastId = transactions[transactions.length - 1].id;
  }
}

const fetch = async (options: FetchOptions) => {
  const dayFilter = `timestamp.ge=${toIso(options.startOfDay)}&timestamp.lt=${toIso(options.startOfDay + ONE_DAY)}`;

  const [dailyActiveUsers, dailyTransactionsCount] = await Promise.all([
    countUniqueSenders(dayFilter),
    httpGet(`${TRANSACTIONS_API}/count?${dayFilter}`),
  ]);

  return { dailyActiveUsers, dailyTransactionsCount };
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.TEZOS],
  protocolType: ProtocolType.CHAIN,
  start: "2018-06-30",
  methodology: {
    ActiveUsers: "Unique accounts that sent at least one transaction during the UTC day, excluding contracts.",
    TransactionsCount: "All Tezos transactions during the UTC day, including internal contract calls.",
  },
};

export default adapter;
