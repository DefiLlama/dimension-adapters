import { ethers } from "ethers";
import { CHAIN } from "../helpers/chains";
import { evmEventIncentivesExport, EvmEventProtocolConfig } from "../helpers/incentives/evmEvents";
import { createFactoryExports } from "./registry";

/**
 * Registry of incentives adapters backed by EVM reward/claim event logs (`RewardPaid`,
 * `RewardsClaimed`, `Claimed`, `Claim`, etc.). Engine lives in `helpers/incentives/evmEvents.ts`.
 */

const padAddress = (address: string) => ethers.zeroPadValue(address.toLowerCase(), 32);

const configs: Record<string, EvmEventProtocolConfig> = {
  "sky": {
    methodology: "Tracks SKY farming rewards distributed through the Sky Incentives contract.",
    breakdownMethodology: {
      "Farming Rewards": "RewardPaid events from the Sky Incentives contract on Ethereum.",
    },
    chains: {
      [CHAIN.ETHEREUM]: {
        start: "2024-09-24",
        events: [
          {
            targets: ["0x0650caf159c5a49f711e8169d4336ecb9b950275"], // Sky Incentives
            eventAbi: "event RewardPaid(address indexed user, uint256 reward)",
            amountArg: "reward",
            token: "0x56072c95faa701256059aa122697b133aded9279", // SKY
            label: "Farming Rewards",
          },
        ],
      },
    },
  },

  "aave": {
    methodology: "Tracks AAVE rewards claimed by protocol users from stkGHO and the Aave IncentivesController.",
    breakdownMethodology: {
      "GHO Incentives": "RewardsClaimed events from the stkGHO contract on Ethereum.",
      "Lending/Borrowing Rewards": "RewardsClaimed events from the Aave IncentivesController on Ethereum.",
    },
    chains: {
      [CHAIN.ETHEREUM]: {
        start: "2021-04-26",
        events: [
          {
            targets: ["0x1a88df1cfe15af22b3c4c783d4e6f7f9e0c1885d"], // stkGHO
            eventAbi: "event RewardsClaimed(address indexed from, address indexed to, uint256 amount)",
            amountArg: "amount",
            token: "0x7fc66500c84a76ad7e9c93437bfc5ac33e2ddae9", // AAVE
            label: "GHO Incentives",
          },
          {
            targets: ["0xd784927ff2f95ba542bfc824c8a8a98f3495f6b5"], // IncentivesController
            eventAbi: "event RewardsClaimed(address indexed user, address indexed to, address indexed claimer, uint256 amount)",
            amountArg: "amount",
            token: "0x7fc66500c84a76ad7e9c93437bfc5ac33e2ddae9", // AAVE
            label: "Lending/Borrowing Rewards",
          },
        ],
      },
    },
  },

  "across": {
    methodology: "Tracks ACX distributed through the Across Accelerating Distributor and Merkle Distributor.",
    breakdownMethodology: {
      "Liquidity Rewards": "RewardsWithdrawn events from the Across Accelerating Distributor on Ethereum.",
      "Referral Rewards": "Claimed events from the Across Merkle Distributor on Ethereum.",
    },
    chains: {
      [CHAIN.ETHEREUM]: {
        start: "2022-11-15",
        events: [
          {
            targets: ["0x9040e41ef5e8b281535a96d9a48acb8cfabd9a48"], // AcceleratingDistributor
            eventAbi: "event RewardsWithdrawn(address indexed token, address indexed user, uint256 rewardsPaid, uint256 totalStaked, uint256 totalRewards, uint256 userCumulativeRewardPerToken, uint256 lastUpdateTime)",
            amountArg: "rewardsPaid",
            token: "0x44108f0223a3c3028f5fe7aec7f9bb2e66bef82f", // ACX
            label: "Liquidity Rewards",
          },
          {
            targets: ["0xe50b2ceac4f60e840ae513924033e753e2366487"], // MerkleDistributor
            eventAbi: "event Claimed(address indexed caller, uint256 windowIndex, address indexed account, uint256 accountIndex, uint256 amount, address indexed rewardToken)",
            amountArg: "amount",
            token: "0x44108f0223a3c3028f5fe7aec7f9bb2e66bef82f", // ACX
            label: "Referral Rewards",
          },
        ],
      },
    },
  },

  "liquity": {
    methodology: "Tracks LQTY rewards distributed to Stability Pool depositors, frontends, and Uniswap LPs.",
    breakdownMethodology: {
      "Stability Pool Rewards": "LQTYPaidToDepositor and LQTYPaidToFrontEnd events from the Liquity Stability Pool on Ethereum.",
      "Uniswap LP Rewards": "RewardPaid events from the LQTY-ETH Uniswap LP staking contract on Ethereum.",
    },
    chains: {
      [CHAIN.ETHEREUM]: {
        start: "2021-04-05",
        events: [
          {
            targets: ["0x66017d22b0f8556afdd19fc67041899eb65a21bb"], // StabilityPool
            eventAbi: "event LQTYPaidToDepositor(address indexed _depositor, uint256 _LQTY)",
            amountArg: "_LQTY",
            token: "0x6dea81c8171d0ba574754ef6f8b412f2ed88c54d", // LQTY
            label: "Stability Pool Rewards",
          },
          {
            targets: ["0x66017d22b0f8556afdd19fc67041899eb65a21bb"], // StabilityPool
            eventAbi: "event LQTYPaidToFrontEnd(address indexed _frontEnd, uint256 _LQTY)",
            amountArg: "_LQTY",
            token: "0x6dea81c8171d0ba574754ef6f8b412f2ed88c54d", // LQTY
            label: "Stability Pool Rewards",
          },
          {
            targets: ["0xd37a77e71ddf3373a79be2ebb76b6c4808bdf0d5"], // Unipool (LQTY-ETH LP)
            eventAbi: "event RewardPaid(address indexed user, uint256 reward)",
            amountArg: "reward",
            token: "0x6dea81c8171d0ba574754ef6f8b412f2ed88c54d", // LQTY
            label: "Uniswap LP Rewards",
          },
        ],
      },
    },
  },

  "gmx": {
    methodology: "Tracks esGMX vested into GMX by GLP LPs and referral affiliates via vester contracts on Arbitrum and Avalanche.",
    breakdownMethodology: {
      "GLP LP Vesting": "Claim events from GLP Vester contracts on Arbitrum and Avalanche.",
      "Affiliate Vesting": "Claim events from Affiliate Vester contracts on Arbitrum and Avalanche.",
    },
    chains: {
      [CHAIN.ARBITRUM]: {
        start: "2021-09-01",
        events: [
          {
            targets: ["0xa75287d2f8b217273e7fcd7e86ef07d33972042e"], // GLP Vester
            eventAbi: "event Claim(address receiver, uint256 amount)",
            amountArg: "amount",
            token: "0xfc5a1a6eb076a2c7ad06ed22c90d7e710e35ad0a", // GMX
            label: "GLP LP Vesting",
          },
          {
            targets: ["0x7c100c0f55a15221a4c1c5a25db8c98a81df49b2"], // Affiliate Vester
            eventAbi: "event Claim(address receiver, uint256 amount)",
            amountArg: "amount",
            token: "0xfc5a1a6eb076a2c7ad06ed22c90d7e710e35ad0a", // GMX
            label: "Affiliate Vesting",
          },
        ],
      },
      [CHAIN.AVAX]: {
        start: "2022-01-01",
        events: [
          {
            targets: ["0x62331a7bd1dfb3a7642b7db50b5509e57ca3154a"], // GLP Vester
            eventAbi: "event Claim(address receiver, uint256 amount)",
            amountArg: "amount",
            token: "0x62edc0692bd897d2295872a9ffcac5425011c661", // GMX
            label: "GLP LP Vesting",
          },
          {
            targets: ["0x754ec029ef9926184b4cfdea7756fbbae7f326f7"], // Affiliate Vester
            eventAbi: "event Claim(address receiver, uint256 amount)",
            amountArg: "amount",
            token: "0x62edc0692bd897d2295872a9ffcac5425011c661", // GMX
            label: "Affiliate Vesting",
          },
        ],
      },
    },
  },

  "tokenlon": {
    methodology: "Tracks LON claimed by users through Tokenlon's continuous mining program.",
    breakdownMethodology: {
      "Continious Mining": "Claimed events from the Tokenlon MerkleRedeem contract on Ethereum.",
    },
    chains: {
      [CHAIN.ETHEREUM]: {
        start: "2020-12-23",
        events: [
          {
            targets: ["0x0000000006a0403952389b70d8ee4e45479023db"], // MerkleRedeem
            eventAbi: "event Claimed(address indexed _claimant, uint256 _balance)",
            amountArg: "_balance",
            token: "0x0000000000095413afc295d19edeb1ad7b71c952", // LON
            label: "Continious Mining",
          },
        ],
      },
    },
  },

  "eigenlayer": {
    methodology: "Tracks EIGEN programmatic incentives claimed through the EigenLayer RewardsCoordinator.",
    breakdownMethodology: {
      "Programmatic Incentives": "RewardsClaimed events for EIGEN from the RewardsCoordinator proxy on Ethereum.",
    },
    chains: {
      [CHAIN.ETHEREUM]: {
        start: "2024-09-30",
        events: [
          {
            targets: ["0x7750d328b314effa365a0402ccfd489b80b0adda"], // RewardsCoordinator Proxy
            eventAbi: "event RewardsClaimed(bytes32 root, address indexed earner, address indexed claimer, address indexed recipient, address token, uint256 claimedAmount)",
            amountArg: "claimedAmount",
            token: "0xec53bf9167f50cdeb3ae105f56099aaab9061f83", // EIGEN
            filter: (args: any) => String(args.token).toLowerCase() === "0xec53bf9167f50cdeb3ae105f56099aaab9061f83",
            label: "Programmatic Incentives",
          },
        ],
      },
    },
  },

  "dolomite": {
    methodology: "Tracks oDOLO liquidity mining rewards claimed by users on Berachain via the Dolomite Event Emitter.",
    breakdownMethodology: {
      "Liquidity Mining - oDOLO (Berachain)": "RewardClaimed events from the Dolomite Event Emitter for the oDOLO RollingClaims distributor on Berachain, priced as DOLO.",
    },
    chains: {
      [CHAIN.BERACHAIN]: {
        start: "2025-04-24",
        events: [
          {
            targets: ["0x6d40138c99f6d9116f738f44a0e6751a42232486"], // Dolomite Event Emitter
            eventAbi: "event RewardClaimed(address indexed distributor, address indexed user, uint256 epoch, uint256 amount)",
            topics: [
              ethers.id("RewardClaimed(address,address,uint256,uint256)"),
              padAddress("0x79e6e932bf6686a4d357d7821e6e08835ba8a026"), // RollingClaims oDOLO distributor
            ],
            amountArg: "amount",
            // oDOLO is modeled and priced as DOLO
            priceToken: "coingecko:dolomite",
            label: "Liquidity Mining - oDOLO (Berachain)",
          },
        ],
      },
    },
  },
};

const protocols: Record<string, any> = {};
for (const [slug, config] of Object.entries(configs)) {
  protocols[slug] = evmEventIncentivesExport(config);
}

export const { protocolList, getAdapter } = createFactoryExports(protocols);
