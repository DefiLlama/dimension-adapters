import { FetchOptions, ProtocolType, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { httpGet } from "../utils/fetchURL";

const TZKT_API = "https://api.tzkt.io/v1";
const ONE_DAY = 24 * 60 * 60;

const getLastLevelBefore = (timestamp: number) =>
  httpGet(`${TZKT_API}/blocks/${new Date((timestamp - 1) * 1000).toISOString()}/level`);

const fetch = async (options: FetchOptions) => {
  const [previousDayLevel, lastLevel] = await Promise.all([
    getLastLevelBefore(options.startOfDay),
    getLastLevelBefore(options.startOfDay + ONE_DAY),
  ]);

  const dailyNewUsers = await httpGet(
    `${TZKT_API}/accounts/count?firstActivity.gt=${previousDayLevel}&firstActivity.le=${lastLevel}`
  );

  return { dailyNewUsers };
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.TEZOS],
  protocolType: ProtocolType.CHAIN,
  start: "2018-07-01", // the first day, 2018-06-30, holds the genesis accounts
  methodology: {
    NewUsers: "Tezos accounts, including contracts, whose first on-chain activity was during the UTC day.",
  },
};

export default adapter;
