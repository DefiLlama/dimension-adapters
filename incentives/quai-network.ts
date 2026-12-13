import { FetchOptions, ProtocolType, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import fetchURL from "../utils/fetchURL";

const REWARDS_API = "https://rpc.quai.network/rewards";
// Quai mainnet genesis: 2025-02-05 00:00:00 UTC
const GENESIS_TIMESTAMP = 1738713600;

const LABEL_MINING = "Mining Rewards";

const fetch = async (options: FetchOptions) => {
  const dailyTokenIncentives = options.createBalances();

  const data = await fetchURL(REWARDS_API);
  const totalRewards = Number(data?.result);
  if (!Number.isFinite(totalRewards) || totalRewards <= 0) {
    throw new Error(`Quai incentives: invalid rewards response from ${REWARDS_API}`);
  }

  const now = Math.floor(Date.now() / 1000);
  const elapsed = now - GENESIS_TIMESTAMP;
  const windowStart = Math.max(options.startTimestamp, GENESIS_TIMESTAMP);
  const windowEnd = Math.min(options.endTimestamp, now);

  if (elapsed > 0 && windowEnd > windowStart) {
    const ratePerSecond = totalRewards / elapsed;
    const amount = ratePerSecond * (windowEnd - windowStart);
    dailyTokenIncentives.addCGToken("quai-network", amount, LABEL_MINING);
  }

  return { dailyTokenIncentives };
};

const adapter: SimpleAdapter = {
  version: 1,
  protocolType: ProtocolType.CHAIN,
  fetch,
  chains: [CHAIN.QUAI],
  start: "2025-02-05",
  methodology: {
    TokenIncentives:
      "Tracks QUAI block mining rewards linearly prorated from genesis using the cumulative rewards reported by the Quai RPC.",
  },
  breakdownMethodology: {
    TokenIncentives: {
      [LABEL_MINING]:
        "QUAI mining rewards linearly distributed across the period from mainnet genesis (2025-02-05) to present based on cumulative rewards from rpc.quai.network/rewards.",
    },
  },
};

export default adapter;
