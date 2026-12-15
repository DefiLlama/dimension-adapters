import { ethers } from "ethers";
import { CHAIN } from "../helpers/chains";
import { evmEventIncentivesExport, EvmEventProtocolConfig } from "../helpers/incentives/evmEvents";
import { createFactoryExports } from "./registry";

/**
 * Registry of incentives adapters backed by EVM reward/claim event logs (`RewardPaid`,
 * `RewardsClaimed`, `Claimed`, `Claim`, etc.). Engine lives in `helpers/incentives/evmEvents.ts`.
 */

const padAddress = (address: string) => ethers.zeroPadValue(address.toLowerCase(), 32);

const TOKENLON_TEAM_CLAIMANTS = [
  "0xcc734cebf6bd685e1d74ac6b09bf2fca867d7791",
  "0xd3b1617c0fbec30ad3451f113fddc9380815e1a7",
];

// Fables team Safes (same set as dexs/fables.ts); Kind.LIQUID claims to Seeder/Treasury Safe are the company's share, not LP incentives
const FABLES_TEAM_SAFES = [
  "0x385bc909ca7efd34788216ea97346d3ba75c94de", // Seeder Safe (company share weeks 1-2)
  "0x9f887b9930e9e716286333bd8e291f64a8710f6f", // Treasury Safe (company share week 3+)
  "0x215f159881964f1e924dbfe40e9e64181b0d4b73", // Team Safe
  "0xb6bf951dfa853f365e7b9979701dd95f969d5b0d", // Admin Safe
];

const PENDLE_ETH = "ethereum:0x808507121b80c02388fad14726482e061b8da827";
const PENDLE_MARKET_CLAIM_ABI = "event MarketClaimReward(address indexed market, uint256 amount)";
const PENDLE_GAUGE_CONTROLLERS: Array<[string, string, string]> = [
  [CHAIN.ETHEREUM, "Ethereum Market Rewards", "0x47d74516b33ed5d70dde7119a40839f6fcc24e57"],
  [CHAIN.ARBITRUM, "Arbitrum Market Rewards", "0x1e56299ebc8a1010cec26005d12e3e5c5cc2db00"],
  [CHAIN.OPTIMISM, "Optimism Market Rewards", "0x6875e4a945e498fe1b90bbb13cfbaf0b68658c9c"],
  [CHAIN.BSC, "BNB Chain Market Rewards", "0x704478dd72fd7f9b83d1f1e0fc18c14b54f034d0"],
  [CHAIN.BERACHAIN, "Berachain Market Rewards", "0x704478dd72fd7f9b83d1f1e0fc18c14b54f034d0"],
  [CHAIN.SONIC, "Sonic Market Rewards", "0xee708fc793a02f1edd5bb9dbd7fd13010d1f7136"],
  [CHAIN.MANTLE, "Mantle Market Rewards", "0x428f2f93afac3f96b0de59854038c585e06165c8"],
  [CHAIN.BASE, "Base Market Rewards", "0x17f100fb4be2707675c6439468d38249dd993d58"],
  [CHAIN.HYPERLIQUID, "HyperEVM Market Rewards", "0x7e500c6efbb00fd3227888256e477171a1304721"],
];

const ETHFI_ETH = "ethereum:0xfe0c30065b384f05761f15d0cc899d4f9f9cc0eb";
const ETHFI_MERKLE_CLAIMED_ABI = "event Claimed(uint256 index, address account, uint256 amount)";
const ETHFI_SCROLL_TOKEN = "0x056a5fa5da84ceb7f93d36e545c5905607d8bd81";
const ETHFI_OP_TOKEN = "0xe0080d2f853ecddbd81a643dc10da075df26fd3f";

const EQB_ARBITRUM = "arbitrum:0xbfbcfe8873fe28dfa25f1099282b088d52bbad9c";
const EQB_MINTED_ABI = "event Minted(address indexed to, uint256 amount)";
const EQUILIBRIA_MINTERS: Array<[string, string, string]> = [
  [CHAIN.ETHEREUM, "0x52f0bbe0325097ac93e1ec85c32a950e47789ca5", "2023-05-26"],
  [CHAIN.ARBITRUM, "0x09bae4c38b1a9142726c6f08dc4d1260b0c8e94d", "2023-05-26"],
  [CHAIN.BSC, "0xd6ecfd0d5f1dfd3ad30f267a3a29b3e1bc4fd54f", "2023-05-26"],
  [CHAIN.OPTIMISM, "0x52f0bbe0325097ac93e1ec85c32a950e47789ca5", "2023-05-26"],
  [CHAIN.BASE, "0x660e0d05bfbc46c6644af7e06de202762dcc9fa9", "2023-08-01"],
  [CHAIN.SONIC, "0x09bae4c38b1a9142726c6f08dc4d1260b0c8e94d", "2024-12-02"],
  [CHAIN.BERACHAIN, "0x52f0bbe0325097ac93e1ec85c32a950e47789ca5", "2025-01-21"],
  [CHAIN.HYPERLIQUID, "0x0140de476f49b6b42f7b73612b6dc317ab91d3bc", "2025-02-19"],
];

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
      "Continious Mining": "Claimed events from the Tokenlon MerkleRedeem contract on Ethereum, excluding claims by Tokenlon's own multisig signer and the team wallet that forwards its LON to the team multisig.",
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
            filter: (args: any) => !TOKENLON_TEAM_CLAIMANTS.includes(String(args._claimant).toLowerCase()),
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

  "aethir": {
    methodology: "Tracks ATH checker node rewards withdrawn on-chain from the CheckerClaimAndWithdraw contract on Arbitrum.",
    breakdownMethodology: {
      "Checker Node Withdrawals": "EventWithdraw events from the CheckerClaimAndWithdraw contract on Arbitrum.",
    },
    chains: {
      [CHAIN.ARBITRUM]: {
        start: "2024-06-12",
        events: [
          {
            targets: ["0xef90d0b328dc5896d10c54eca93f1ab764f64367"], // CheckerClaimAndWithdraw
            eventAbi: "event EventWithdraw(uint256[] orderIdArray, uint256 withdrawAmount)",
            amountArg: "withdrawAmount",
            priceToken: "coingecko:aethir",
            label: "Checker Node Withdrawals",
          },
        ],
      },
    },
  },

  "auki": {
    methodology: "Tracks AUKI claimed by DePIN operators from the reward pool on Base.",
    breakdownMethodology: {
      "Operator Rewards": "ClaimedReward events from the Auki reward pool contract on Base.",
    },
    chains: {
      [CHAIN.BASE]: {
        start: "2024-09-10",
        events: [
          {
            targets: ["0x7335fd019d13e70b39c735dac68b3e827feddcb1"], // RewardPool
            eventAbi: "event ClaimedReward(address indexed user, uint256 amount)",
            amountArg: "amount",
            token: "0xf9569cfb8fd265e91aa478d86ae8c78b8af55df4", // AUKI
            label: "Operator Rewards",
          },
        ],
      },
    },
  },

  "hyperswap": {
    methodology: "Tracks realized SWAP paid to LPs when xSWAP rewards are redeemed on HyperEVM.",
    breakdownMethodology: {
      "LP Incentives": "FinalizeRedeem events from the xSWAP conversion contract on HyperEVM.",
    },
    chains: {
      [CHAIN.HYPERLIQUID]: {
        start: "2025-10-20",
        events: [
          {
            targets: ["0xf535d7406baf7322171142bb165643821cab01fe"], // xSWAP
            eventAbi: "event FinalizeRedeem(address indexed userAddress, uint256 xSwapAmount, uint256 swapAmount)",
            amountArg: "swapAmount",
            token: "0x03832767bdf9a8ef007449942125ad605acfadb8", // SWAP
            label: "LP Incentives",
          },
        ],
      },
    },
  },

  "nest": {
    methodology: "Tracks NEST gauge emissions sent to the Voter contract for LP gauge rewards on HyperEVM.",
    breakdownMethodology: {
      "LP Gauge Rewards": "gaugeAmount from Minter Emission events on HyperEVM.",
    },
    chains: {
      [CHAIN.HYPERLIQUID]: {
        start: "2025-11-20",
        events: [
          {
            targets: ["0x574f6865140e6929bded24596d78a8d9c07e356d"], // Minter
            eventAbi: "event Emission(uint256 indexed epoch, int256 arg1, uint256 arg2, uint256 arg3, uint256 teamAmount, uint256 gaugeAmount)",
            amountArg: "gaugeAmount",
            token: "0x07c57e32a3c29d5659bda1d3efc2e7bf004e3035", // NEST
            label: "LP Gauge Rewards",
          },
        ],
      },
    },
  },

  "shadow": {
    methodology: "Tracks weekly SHADOW gauge emissions minted by the Minter contract on Sonic.",
    breakdownMethodology: {
      "Gauge Emissions": "Mint events from the Shadow Minter contract on Sonic.",
    },
    chains: {
      [CHAIN.SONIC]: {
        start: "2025-01-15",
        events: [
          {
            targets: ["0xc7022f359cd1bda8ab8a19d1f19d769cbf7f3765"], // Minter
            eventAbi: "event Mint(address indexed sender, uint256 weekly)",
            amountArg: "weekly",
            token: "0x3333b97138d4b086720b5ae8a7844b1345a33333", // SHADOW
            label: "Gauge Emissions",
          },
        ],
      },
    },
  },

  "etherex": {
    methodology: "Tracks weekly REX gauge emissions minted by the Minter contract on Linea.",
    breakdownMethodology: {
      "Gauge Emissions": "Mint events from the Etherex Minter contract on Linea.",
    },
    chains: {
      [CHAIN.LINEA]: {
        start: "2025-08-14",
        events: [
          {
            targets: ["0x0b6d3b42861ee8abfcaac818033694e758ecc3eb"], // Minter
            eventAbi: "event Mint(address indexed sender, uint256 weekly)",
            amountArg: "weekly",
            token: "0xefd81eec32b9a8222d1842ec3d99c7532c31e348", // REX
            label: "Gauge Emissions",
          },
        ],
      },
    },
  },

  "thena": {
    methodology: "Tracks weekly THE emissions minted by the Thena Minter contract on BSC.",
    breakdownMethodology: {
      "Emissions": "weekly amounts from Mint events on the Thena Minter contract on BSC.",
    },
    chains: {
      [CHAIN.BSC]: {
        start: "2023-01-12",
        events: [
          {
            targets: ["0x86069feb223ee303085a1a505892c9d4bdbee996"], // Minter
            eventAbi: "event Mint(address indexed sender, uint256 weekly, uint256 circulating_supply, uint256 circulating_emission)",
            amountArg: "weekly",
            token: "0xf4c8e32eadec4bfe97e0f595add0f4450a863a11", // THE
            label: "Emissions",
          },
        ],
      },
    },
  },

  "fables": {
    methodology: "Tracks FABLES LP gauge emissions claimed by staked liquidity providers from FablesEmissionStream on Robinhood Chain, excluding veFABLES rebases and the team's share.",
    breakdownMethodology: {
      "LP Gauge Emissions": "Kind.LIQUID (kind = 0) Claimed events from FablesEmissionStream on Robinhood Chain, excluding claims to Fables team Safes.",
    },
    chains: {
      [CHAIN.ROBINHOOD]: {
        start: "2026-10-21",
        events: [
          {
            targets: ["0x4aa54fa62bc8f6052fb4d3494a3fa79741bda14c"], // FablesEmissionStream (Sourcify verified, chain 4663)
            eventAbi: "event Claimed(bytes32 indexed key, uint8 kind, uint256 indexed id, uint256 amount, address indexed to, uint64 asOf)",
            amountArg: "amount",
            token: "0xb63d07cef74be747231d601bb2faa6b252c68106", // FABLES
            filter: (args: any) => Number(args.kind) === 0 && !FABLES_TEAM_SAFES.includes(String(args.to).toLowerCase()),
            label: "LP Gauge Emissions",
          },
        ],
      },
    },
  },

  "pendle": {
    methodology: "Tracks PENDLE incentive distributions via GaugeController MarketClaimReward events across 9 chains, plus legacy Ethereum LP mining and Merkle distributor claims.",
    breakdownMethodology: {
      ...Object.fromEntries(
        PENDLE_GAUGE_CONTROLLERS.map(([, label]) => [label, `MarketClaimReward events from PendleGaugeController (${label}).`]),
      ),
      "LP Mining V1": "PendleRewardsSettled events from V1 liquidity mining contracts on Ethereum.",
      "LP Mining V2": "PendleRewardsSettled events from V2 liquidity mining contracts on Ethereum.",
      "Merkle Distributor": "Claimed events from PendleMerkleDistributor on Ethereum.",
    },
    chains: {
      ...Object.fromEntries(
        PENDLE_GAUGE_CONTROLLERS.filter(([chain]) => chain !== CHAIN.ETHEREUM).map(([chain, label, controller]) => [
          chain,
          {
            events: [
              {
                targets: [controller],
                eventAbi: PENDLE_MARKET_CLAIM_ABI,
                amountArg: "amount",
                priceToken: PENDLE_ETH,
                label,
              },
            ],
          },
        ]),
      ),
      [CHAIN.ETHEREUM]: {
        start: "2021-04-27",
        events: [
          {
            targets: ["0x47d74516b33ed5d70dde7119a40839f6fcc24e57"], // Ethereum GaugeController
            eventAbi: PENDLE_MARKET_CLAIM_ABI,
            amountArg: "amount",
            priceToken: PENDLE_ETH,
            label: "Ethereum Market Rewards",
          },
          {
            targets: [
              "0x6f40a68e99645c60f14b497e75ae024777d61726", // Aave Liquidity Mining
              "0x5b1c59eb6872f88a92469751a034b9b5ada9a73f", // Compound Liquidity Mining
              "0x0f3bccbfef1dc227f33a11d7a51cd02dead208c8", // SushiSwap Liquidity Mining
              "0xa78029ab5235b9a83ec45ed036042db26c6e4300", // Liquidity Mining V1
            ],
            eventAbi: "event PendleRewardsSettled(uint256 expiry, address user, uint256 amount)",
            amountArg: "amount",
            priceToken: PENDLE_ETH,
            label: "LP Mining V1",
          },
          {
            targets: [
              "0x2c09fd74e80ce12bebbc8f56fab8633ea41c2bcc",
              "0x309d8cf8f7c3340b50ff0ef457075a3c5792203f",
              "0x529c513dde7968e19e79e38ff94d36e4c3c21eb7",
              "0xa660c9aaa46b696df01768e1d2d88ce2d5293778",
              "0xfb0e378b3ed6d7f8b73230644d945e28fd7f7b03",
              "0x07c87cfe096c417212eab4152d365f0f7dc6fce4",
              "0x071dc669be57c1b3053f746db20cb3bf54383aea",
              "0xfc3468da89cb5bdf893242ece0324b51ea6482c6",
              "0x94a7432b811e29128964fba993f159928744e7c7",
              "0x31fc01529419ee9623afc5b65d7d72102d116e90",
              "0xa26da78fe6c8d4ba2f1779fd36aed994a8a50bee",
            ],
            eventAbi: "event PendleRewardsSettled(address user, uint256 amount)",
            amountArg: "amount",
            priceToken: PENDLE_ETH,
            label: "LP Mining V2",
          },
          {
            targets: ["0x08c317d3f9d05b84cba33876f1dbc7617954c2f0"], // PendleMerkleDistributor
            eventAbi: "event Claimed(address indexed user, uint256 amount)",
            amountArg: "amount",
            priceToken: PENDLE_ETH,
            label: "Merkle Distributor",
          },
        ],
      },
    },
  },

  "etherfi": {
    methodology: "Tracks ETHFI reward claims from seasonal MerkleDistributor and Liquid ETH Rewards contracts across Ethereum, Arbitrum, and Base, plus ETHFI-denominated Cash cashback on Scroll and Optimism.",
    breakdownMethodology: {
      "Ethereum ETHFI Claims": "Claimed events from MerkleDistributor season tranches and Liquid ETH Rewards contracts on Ethereum.",
      "Arbitrum ETHFI Claims": "Claimed events from MerkleDistributor season tranches on Arbitrum.",
      "Base ETHFI Claims": "Claimed events from MerkleDistributor on Base.",
      "Scroll Cashback": "ETHFI-denominated Cashback events from CashEventEmitter contracts on Scroll.",
      "Optimism Cashback": "ETHFI-denominated CashbackAwarded events from the CashbackDistributor on Optimism.",
    },
    chains: {
      [CHAIN.ETHEREUM]: {
        start: "2024-03-13",
        deadFrom: "2025-04-01",
        events: [
          {
            targets: [
              "0x93fff4028927f53f708534397ed349b9cd4e2f9f", // S1T1
              "0x1baa2146e5b258a2cc516166a095dbc22caacfe6", // S1T2
              "0x227dd729c7ca1eb91c22dac0c4b1abad75b8365a", // S1T3
              "0x64776b0907b839e759f91a5a328ea143067ddcd7", // S2T1
              "0x87eb1c0f3827cb91bef234f61e4a5594280754e9", // S2T2
              "0x7aec93210fd857bfb1e7919cb9ef30731494c003", // S2T3
              "0x0c1e1a20566321de81841e61a75b2b949610cb39", // S2T4
              "0xbd456973dfd5b00b07ce5307110c77e3f228ca3c", // S3T1
              "0xce6460b8e97d7be72a9f525fa5b49c62d06d2b46", // S3T2
              "0xf5a6d0642c7e02b250a5ada440f901d211b40506", // S3T3
              "0xa8037a13f5b0d6dc91a1c4c75b31a79a2986e24b", // Liquid ETH Rewards 2
              "0x2882f978460d1229f1d0414ce91d0061b81adc2c", // Liquid ETH Rewards 3
            ],
            eventAbi: ETHFI_MERKLE_CLAIMED_ABI,
            amountArg: "amount",
            priceToken: ETHFI_ETH,
            label: "Ethereum ETHFI Claims",
          },
          {
            targets: ["0xf0164d48b308c42ae028e3379b2fb620e70f8780"], // Liquid ETH Rewards 1
            eventAbi: "event Claimed(bytes32 root, address account, address token, uint256 amount)",
            amountArg: "amount",
            priceToken: ETHFI_ETH,
            filter: (args: any) => String(args.token).toLowerCase() === "0xfe0c30065b384f05761f15d0cc899d4f9f9cc0eb",
            label: "Ethereum ETHFI Claims",
          },
        ],
      },
      [CHAIN.ARBITRUM]: {
        start: "2024-07-17",
        deadFrom: "2025-01-01",
        events: [
          {
            targets: [
              "0xc5fde679f52e9bd896ab1dee5265f9a80c672512", // S2T1
              "0x2c999fd1543dd5a228acd0173092af10e3a8eeda", // S2T2
              "0x390624d61f03075d7e14d909d6c3f46ecac8b984", // S2T3
              "0x4dea1271dfae80f4f3324b3a50c33abdbea89a57", // S3T1
              "0x637ee65658cb8f6524c051f76677e791ddc10bd4", // S3T2
            ],
            eventAbi: ETHFI_MERKLE_CLAIMED_ABI,
            amountArg: "amount",
            priceToken: ETHFI_ETH,
            label: "Arbitrum ETHFI Claims",
          },
        ],
      },
      [CHAIN.BASE]: {
        start: "2024-10-01",
        deadFrom: "2025-01-01",
        events: [
          {
            targets: ["0x7b6a67f1031c1d8c7bab1cf001bdaf83271241fb"], // S3T1
            eventAbi: ETHFI_MERKLE_CLAIMED_ABI,
            amountArg: "amount",
            priceToken: ETHFI_ETH,
            label: "Base ETHFI Claims",
          },
        ],
      },
      [CHAIN.SCROLL]: {
        start: "2025-09-01",
        deadFrom: "2025-11-01",
        events: [
          {
            targets: [
              "0x380b2e96799405be6e3d965f4044099891881acb",
              "0x357b440cfcd9677a99f2f85d5297c141b8837a9b",
            ],
            eventAbi: "event Cashback(address indexed safe, uint256 spendingInUsd, address indexed recipient, address cashbackToken, uint256 cashbackAmountInToken, uint256 cashbackInUsd, uint256 cashbackType, bool indexed paid)",
            amountArg: "cashbackAmountInToken",
            priceToken: ETHFI_ETH,
            filter: (args: any) => String(args.cashbackToken).toLowerCase() === ETHFI_SCROLL_TOKEN,
            label: "Scroll Cashback",
          },
        ],
      },
      [CHAIN.OPTIMISM]: {
        start: "2026-09-01",
        events: [
          {
            targets: ["0x38f2fbb259f042de3a601e0f7135f768de08f5a2"], // CashbackDistributor
            eventAbi: "event CashbackAwarded(bytes32 indexed claimId, address indexed recipient, address indexed token, uint256 amount, uint256 sEthfiAmount)",
            topics: [
              ethers.id("CashbackAwarded(bytes32,address,address,uint256,uint256)"),
              null,
              null,
              padAddress(ETHFI_OP_TOKEN),
            ],
            amountArg: "amount",
            priceToken: ETHFI_ETH,
            label: "Optimism Cashback",
          },
        ],
      },
    },
  },

  "equilibria": {
    methodology: "Tracks EQB tokens minted and distributed to Pendle LP stakers across Equilibria minter contracts.",
    breakdownMethodology: {
      "Pendle LP Incentives": "Minted events from Equilibria minter contracts across Ethereum, Arbitrum, BNB Chain, Optimism, Base, Sonic, Berachain, and HyperEVM.",
    },
    chains: Object.fromEntries(
      EQUILIBRIA_MINTERS.map(([chain, minter, start]) => [
        chain,
        {
          ...(start ? { start } : {}),
          events: [
            {
              targets: [minter],
              eventAbi: EQB_MINTED_ABI,
              amountArg: "amount",
              priceToken: EQB_ARBITRUM,
              label: "Pendle LP Incentives",
            },
          ],
        },
      ]),
    ),
  },

  "eloscape": {
    methodology: "Tracks ELO tokens minted to miners claiming mining rewards from the Eloscape grid on Elysium.",
    breakdownMethodology: {
      "Mining": "ELO Transfer mint events (from zero address) emitted when miners claim rewards from the Eloscape grid (0xFa5856b6f352C0E7863D7F5502564130215bf80F), excluding the 120,000 ELO genesis mint.",
    },
    chains: {
      [CHAIN.ELYSIUM]: {
        start: "2026-11-12",
        events: [
          {
            targets: ["0xe107e5D99910F544f88ef961E3cA6d88F06f29DD"], // ELO token (minter = Eloscape grid 0xFa5856b6f352C0E7863D7F5502564130215bf80F)
            eventAbi: "event Transfer(address indexed from, address indexed to, uint256 value)",
            topics: [
              ethers.id("Transfer(address,address,uint256)"),
              ethers.ZeroHash,
            ],
            amountArg: "value",
            token: "0xe107e5D99910F544f88ef961E3cA6d88F06f29DD",
            // Exclude the one-time 120,000 ELO genesis mint in tx 0xfce6e3cc0d5187e6ea8ce8058eeb782a40972a73e0bb805978eb680db1e514c6
            filter: (args: any) => String(args.to).toLowerCase() !== "0x2c5496096ffd4ebea62a0d1fe6bb0ea9b7f684cf",
            label: "Mining",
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
