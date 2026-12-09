import { FetchOptions, ProtocolType, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

const START_TIMESTAMP = 1643112000; // 2022-01-25
const TOTAL_SUPPLY = 1_000_000_000;
const MONTH_SECONDS = 2629743;
const YEAR_SECONDS = 31556926;

// Rewards: 34% of supply released in 72 monthly steps starting 1 month after TGE
const REWARDS_STEPS = 72;
const REWARDS_PER_STEP = (TOTAL_SUPPLY * 0.34) / REWARDS_STEPS;

// Exodus Upgrade: 100M ACA/year for 6 years starting Oct 16, 2023 (50% farming, 50% staking)
const EMISSION_START = 1697414400; // 2023-10-16
const EMISSION_YEARS = 6;
const EMISSION_END = EMISSION_START + EMISSION_YEARS * YEAR_SECONDS;
const FARMING_EMISSIONS_TOTAL = (100_000_000 / 2) * EMISSION_YEARS;

const LABEL_REWARDS = "Rewards";
const LABEL_FARMING_EMISSIONS = "Farming Emissions";

const fetch = async (options: FetchOptions) => {
  const dailyTokenIncentives = options.createBalances();

  let rewardsAmount = 0;
  for (let i = 0; i < REWARDS_STEPS; i++) {
    const stepTs = START_TIMESTAMP + (i + 1) * MONTH_SECONDS;
    if (stepTs >= options.startTimestamp && stepTs < options.endTimestamp) {
      rewardsAmount += REWARDS_PER_STEP;
    }
  }
  if (rewardsAmount > 0) {
    dailyTokenIncentives.addCGToken("acala", rewardsAmount, LABEL_REWARDS);
  }

  const overlapStart = Math.max(EMISSION_START, options.startTimestamp);
  const overlapEnd = Math.min(EMISSION_END, options.endTimestamp);
  if (overlapEnd > overlapStart) {
    const farmingAmount =
      (FARMING_EMISSIONS_TOTAL * (overlapEnd - overlapStart)) /
      (EMISSION_END - EMISSION_START);
    dailyTokenIncentives.addCGToken("acala", farmingAmount, LABEL_FARMING_EMISSIONS);
  }

  return { dailyTokenIncentives };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  protocolType: ProtocolType.CHAIN,
  fetch,
  chains: [CHAIN.ACALA],
  start: "2022-01-25",
  methodology: {
    TokenIncentives:
      "Tracks ACA community rewards (72 monthly steps) and Exodus Upgrade farming emissions (50M ACA/year for 6 years from Oct 2023).",
  },
  breakdownMethodology: {
    TokenIncentives: {
      [LABEL_REWARDS]:
        "34% of initial ACA supply distributed across 72 monthly steps starting after TGE.",
      [LABEL_FARMING_EMISSIONS]:
        "50% farming share of the Exodus Upgrade 100M ACA/year emissions over 6 years (2023–2029).",
    },
  },
};

export default adapter;
