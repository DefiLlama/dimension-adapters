import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// STONX (Ekubo Stock Liquidity Token) on Robinhood Chain
const STONX_TOKEN = "0x570c5aa79c798e7a418412cc8399ae5bcce570c5";
// Ekubo Ve33 extension
const VE33 = "0xd18685a514e59b06d59824e16db07e73345d9953";

const EMISSIONS_SCHEDULED_ABI =
  "event EmissionsScheduled(address funder, uint64 startTime, uint64 endTime, uint160 rewardRate, uint128 amount)";

const LABEL_LP_INCENTIVES = "LP Incentives";

const fetch = async (options: FetchOptions) => {
  const dailyTokenIncentives = options.createBalances();

  // Fetch all committed Ve33 emission schedules from chain genesis (few schedules, cached in cloud)
  const schedules = await options.getLogs({
    target: VE33,
    eventAbi: EMISSIONS_SCHEDULED_ABI,
    fromBlock: 1,
    cacheInCloud: true,
  });

  for (const log of schedules) {
    const startTime = Number(log.startTime);
    const endTime = Number(log.endTime);
    if (endTime <= startTime) continue;

    const overlapStart = Math.max(startTime, options.startTimestamp);
    const overlapEnd = Math.min(endTime, options.endTimestamp);
    if (overlapEnd <= overlapStart) continue;

    const amount = BigInt(log.amount);
    if (amount === 0n) continue;

    const proRata = (amount * BigInt(overlapEnd - overlapStart)) / BigInt(endTime - startTime);
    if (proRata > 0n) {
      dailyTokenIncentives.add(STONX_TOKEN, proRata, LABEL_LP_INCENTIVES);
    }
  }

  return { dailyTokenIncentives };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ROBINHOOD],
  start: "2026-07-24",
  methodology: {
    TokenIncentives:
      "Tracks STONX streamed to liquidity providers through Ekubo Ve33 EmissionsScheduled commitments on Robinhood Chain, attributed pro-rata over each schedule's duration.",
  },
  breakdownMethodology: {
    TokenIncentives: {
      [LABEL_LP_INCENTIVES]:
        "STONX emitted linearly over each EmissionsScheduled interval on the Ve33 contract.",
    },
  },
};

export default adapter;
