import { ethers } from "ethers";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// Canonical Arbitrum RDNT V2 used for pricing across all chains
const RDNT_PRICE_TOKEN = "arbitrum:0x3082cc23568ea640225c2467653db90e9250aaa0";

const TRANSFER_ABI = "event Transfer(address indexed from, address indexed to, uint256 value)";
const TRANSFER_TOPIC = ethers.id("Transfer(address,address,uint256)");
// Radiant V1 IncentivesController emits RewardPaid(address indexed user, address indexed rewardToken, uint256 reward)
const V1_REWARD_PAID_ABI =
  "event RewardPaid(address indexed user, address indexed rewardToken, uint256 reward)";
const V1_REWARD_PAID_TOPIC = ethers.id("RewardPaid(address,address,uint256)");

const LABEL_V1 = "V1 Lending/Borrowing Rewards Emissions";
const LABEL_V2 = "V2 Lending/Borrowing Rewards Emissions";

const chainConfig: Record<
  string,
  {
    rdnt: string;
    cic: string;
    v1Controller?: string;
    v1Rdnt?: string;
    start?: string;
  }
> = {
  [CHAIN.ARBITRUM]: {
    rdnt: "0x3082cc23568ea640225c2467653db90e9250aaa0",
    cic: "0xebc85d44cefb1293707b11f707bd3cec34b4d5fa",
    v1Controller: "0xc2054a8c33bfce28de8af4af548c48915c455c13",
    v1Rdnt: "0x0c4681e6c0235179ec3d4f4fc4df3d14fdd96017",
    start: "2022-07-24",
  },
  [CHAIN.BSC]: {
    rdnt: "0xf7de7e8a6bd59ed41a4b5fe50278b3b7f31384df",
    cic: "0x7c16abb090d3fb266e9d17f60174b632f4229933",
  },
  [CHAIN.BASE]: {
    rdnt: "0xd722e55c1d9d9fa0021a5215cbb904b92b3dc5d4",
    cic: "0xabc44f1711c94cb72b96bf7dc24b567886359d71",
  },
  [CHAIN.ETHEREUM]: {
    rdnt: "0x137ddb47ee24eaa998a535ab00378d6bfa84f893",
    cic: "0x14b0a611230dc48e9cc048d3ae5279847bf30919",
  },
};

const fetch = async (options: FetchOptions) => {
  const dailyTokenIncentives = options.createBalances();
  const { rdnt, cic, v1Controller, v1Rdnt } = chainConfig[options.chain];

  const v2Logs = await options.getLogs({
    target: rdnt,
    eventAbi: TRANSFER_ABI,
    topics: [TRANSFER_TOPIC, ethers.zeroPadValue(cic, 32)],
  });

  for (const log of v2Logs) {
    const value = BigInt(log.value);
    if (value > 0n) {
      dailyTokenIncentives.add(RDNT_PRICE_TOKEN, value, LABEL_V2, { skipChain: true });
    }
  }

  if (v1Controller && v1Rdnt) {
    const v1Logs = await options.getLogs({
      target: v1Controller,
      eventAbi: V1_REWARD_PAID_ABI,
      topics: [V1_REWARD_PAID_TOPIC, null, ethers.zeroPadValue(v1Rdnt, 32)],
    });

    for (const log of v1Logs) {
      const reward = BigInt(log.reward);
      if (reward > 0n) {
        dailyTokenIncentives.add(RDNT_PRICE_TOKEN, reward, LABEL_V1, { skipChain: true });
      }
    }
  }

  return { dailyTokenIncentives };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  methodology: {
    TokenIncentives:
      "Tracks RDNT emissions distributed to lenders and borrowers via V2 ChefIncentivesController transfers across Arbitrum, BSC, Base, and Ethereum, plus legacy V1 IncentivesController rewards on Arbitrum.",
  },
  breakdownMethodology: {
    TokenIncentives: {
      [LABEL_V1]:
        "Legacy V1 RDNT rewards paid via RewardPaid events from the V1 IncentivesController on Arbitrum.",
      [LABEL_V2]:
        "RDNT V2 transferred out of ChefIncentivesController contracts across Arbitrum, BSC, Base, and Ethereum.",
    },
  },
};

export default adapter;
