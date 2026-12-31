import { ethers } from "ethers";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { addMerklCampaignIncentives } from "../helpers/incentives/merkl";

const DUST = "0xad96c3dffcd6374294e2573a7fbba96097cc8d7c";
const DUST_REWARDS_CONTROLLER = "0x57ea245ccbfab074babb9d01d1f0c60525e52cec";
const REWARDS_CLAIMED_ABI =
  "event RewardsClaimed(address indexed user, address indexed reward, address indexed to, address claimer, uint256 amount)";
const REWARDS_CLAIMED_TOPICS = [
  ethers.id("RewardsClaimed(address,address,address,address,uint256)"),
  null,
  ethers.zeroPadValue(DUST, 32),
];

const LABEL_CONTROLLER = "DUST Incentives";
const LABEL_MERKL = "Merkl Campaigns";

const fetch = async (options: FetchOptions) => {
  const dailyTokenIncentives = options.createBalances();

  const logs = await options.getLogs({
    target: DUST_REWARDS_CONTROLLER,
    eventAbi: REWARDS_CLAIMED_ABI,
    topics: REWARDS_CLAIMED_TOPICS,
  });

  for (const log of logs) {
    const amount = BigInt(log.amount);
    if (amount > 0n) {
      dailyTokenIncentives.add(DUST, amount, LABEL_CONTROLLER);
    }
  }

  await addMerklCampaignIncentives(options, dailyTokenIncentives, {
    chainId: 143,
    token: DUST,
    tokenSymbol: "DUST",
    label: LABEL_MERKL,
  });

  return { dailyTokenIncentives };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.MONAD],
  start: "2025-11-24",
  methodology: {
    TokenIncentives:
      "Tracks DUST incentives distributed through Neverland's DustRewardsController and Merkl campaigns on Monad.",
  },
  breakdownMethodology: {
    TokenIncentives: {
      [LABEL_CONTROLLER]:
        "DUST claimed by users via RewardsClaimed events from Neverland's DustRewardsController on Monad.",
      [LABEL_MERKL]:
        "DUST distributed via Merkl campaigns on Monad, attributed pro-rata over each campaign's active duration.",
    },
  },
};

export default adapter;
