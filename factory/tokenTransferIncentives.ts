import { CHAIN } from "../helpers/chains";
import {
  tokenMint,
  tokenTransferIncentivesExport,
  TokenTransferProtocolConfig,
  ZERO_ADDRESS,
} from "../helpers/incentives/tokenTransfers";
import { createFactoryExports } from "./registry";

/**
 * Registry of incentives adapters backed by ERC20 `Transfer` logs — both token mints
 * (`from = 0x0`, via `tokenMint()`) and transfers from minters, treasuries, or reward
 * distributors. Engine lives in `helpers/incentives/tokenTransfers.ts`.
 */

const LIDO_ETH_SOURCES = [
  "0x3e40d73eb977dc6a537af587d48316fee66e9c8c",
  "0x87d93d9b2c672bf9c9642d853a8682546a5012b5",
  "0x753d5167c31fbeb5b49624314d74a957eb271709",
  "0x55c8de1ac17c1a937293416c9bce5789cbbf61d1",
  "0x12a43b049a7d330cb8aeab5113032d18ae9a9030",
  "0x17f6b2c738a63a8d3a113a228cfd0b373244633d",
  "0xde06d17db9295fa8c4082d4f73ff81592a3ac437",
  "0x834560f580764bc2e0b16925f8bf229bb00cb759",
  "0x13c6ef8d45afbccf15ec0701567cc9fad2b63ce8",
];
const LIDO_OP_SOURCE = "0x5033823f27c5f977707b58f0351adcd732c955dd";
const LIDO_ARB_SOURCE = "0x8c2b8595ea1b627427efe4f29a64b145df439d16";
const LIDO_EXCLUSIONS = [
  ...LIDO_ETH_SOURCES,
  LIDO_OP_SOURCE,
  LIDO_ARB_SOURCE,
  // bridge contracts (Polygon, Arbitrum, Optimism)
  "0x40ec5b33f54e0e8a33a975908c5ba1c14e5bbbdf",
  "0xa3a7b6f88361f48403514059f1f16c8e78d60eec",
  "0x99c9fc46f92e8a1c0dec1b1747d010903e884be1",
  // OTC treasury diversification sale (Dragonfly 10M LDO DAI->vested LDO, 2022-08-19)
  "0xa9b2f5ce3aae7374a62313473a74c98baa7fa70e",
  ZERO_ADDRESS,
];

const FLUID_TOKEN = "0x6f40d4a6237c257fff2db00fa0510deeecd303eb";
const FLUID_DAO_TREASURY = "0x28849d2b63fa8d361e5fc15cb8abb13019884d09";
const FLUID_AIRDROP_DISTRIBUTORS = [
  "0x1ba631331503f0486538cb707c6685cbc6b28944",
  "0x6300080a77ffff563b542978555d121ded05b896",
  "0xac838332afc2937fded89c16a59b2ed8e8e2743c",
];

const configs: Record<string, TokenTransferProtocolConfig> = {
  // --- Mints (Group A) ---

  "mineloot": {
    methodology: "Tracks LOOT minted directly to the GridMining contract as round emissions.",
    breakdownMethodology: {
      "Mining Emissions": "LOOT minted from the zero address to GridMining on Base (excludes constructor mint to owner).",
    },
    chains: {
      [CHAIN.BASE]: {
        start: "2026-03-09",
        transfers: [
          tokenMint({
            token: "0x00e701eff4f9dc647f1510f835c5d1ee7e41d28f", // LOOT
            to: "0xa8e2f506adcbbf18733a9f0f32e3d70b1a34d723", // GridMining
            label: "Mining Emissions",
          }),
        ],
      },
    },
  },

  "minebean": {
    methodology: "Tracks BEAN minted directly to the GridMining contract as round emissions.",
    breakdownMethodology: {
      "Mining Emissions": "BEAN minted from the zero address to GridMining on Base.",
    },
    chains: {
      [CHAIN.BASE]: {
        start: "2026-02-25",
        transfers: [
          tokenMint({
            token: "0x5c72992b83e74c4d5200a8e8920fb946214a5a5d", // BEAN
            to: "0x9632495bdb93fd6b0740ab69cc6c71c9c01da4f0", // GridMining
            label: "Mining Emissions",
          }),
        ],
      },
    },
  },

  "sushi": {
    methodology: "Tracks SUSHI minted to MasterChef V1 for LP reward distribution.",
    breakdownMethodology: {
      "MasterChef LP Rewards": "SUSHI minted from the zero address to MasterChef V1 on Ethereum.",
    },
    chains: {
      [CHAIN.ETHEREUM]: {
        start: "2020-08-28",
        transfers: [
          tokenMint({
            token: "0x6b3595068778dd592e39a122f4f5a5cf09c90fe2", // SUSHI
            to: "0xc2edad668740f1aa35e4d8f227fb8e17dca888cd", // MasterChef V1
            label: "MasterChef LP Rewards",
          }),
        ],
      },
    },
  },

  "balancer": {
    methodology: "Tracks newly minted BAL tokens distributed to liquidity providers.",
    breakdownMethodology: {
      "Liquidity Providers": "BAL minted from the zero address on Ethereum for LP incentives.",
    },
    chains: {
      [CHAIN.ETHEREUM]: {
        start: "2020-06-23",
        transfers: [
          tokenMint({
            token: "0xba100000625a3754423978a60c9317c58a424e3d", // BAL
            label: "Liquidity Providers",
          }),
        ],
      },
    },
  },

  "mercury": {
    methodology: "Tracks MRCY minted to players as grid-mining gameplay rewards.",
    breakdownMethodology: {
      "Mining": "MRCY minted from the zero address on HyperEVM, excluding the initial LP seed allocation.",
    },
    chains: {
      [CHAIN.HYPERLIQUID]: {
        start: "2026-06-16",
        transfers: [
          tokenMint({
            token: "0x1145d266ad5a9411fd47ec4d4d48bc265682a1f6", // MRCY
            excludeTo: ["0xf6047dac008f9fe3c855b1c3b0d7c3001e2a798e"], // initial LP seed
            label: "Mining",
          }),
        ],
      },
    },
  },

  "claimrush": {
    methodology: "Tracks CLAIM mined by the current King and minted to MineCore.",
    breakdownMethodology: {
      "King Mining": "CLAIM minted from the zero address to MineCore on Base.",
    },
    chains: {
      [CHAIN.BASE]: {
        start: "2026-05-29",
        transfers: [
          tokenMint({
            token: "0x059d278233fec14cb6d1a74e6fb482bc3f91adbf", // CLAIM
            to: "0xd4755998e3957b48f74bcba08b842df64451eda7", // MineCore
            label: "King Mining",
          }),
        ],
      },
    },
  },

  "land": {
    methodology: "Tracks LAND minted to players as gameplay rewards.",
    breakdownMethodology: {
      "Mining Rewards": "LAND minted from the zero address on Base, excluding the initial deployer allocation.",
    },
    chains: {
      [CHAIN.BASE]: {
        start: "2026-05-05",
        transfers: [
          tokenMint({
            token: "0xb738b1568f08b0d6894a580ef805e9298ebfab46", // LAND
            excludeTo: ["0xa9f65861c9bf68497bce6f30c5b20d0ed64d216e"], // deployer initial mint
            label: "Mining Rewards",
          }),
        ],
      },
    },
  },

  "dune-supply": {
    methodology: "Tracks SPICE minted from the zero address directly to GridMining (round emissions).",
    breakdownMethodology: {
      "Mining Emissions": "SPICE minted from the zero address to GridMining on Arbitrum.",
    },
    chains: {
      [CHAIN.ARBITRUM]: {
        start: "2026-04-28",
        transfers: [
          tokenMint({
            token: "0x2708734df700ce0e7af8d5e7a32785517ad93b3e", // SPICE
            to: "0x273c1feb169efa613e28c6678d9ecb8576bde959", // GridMining
            label: "Mining Emissions",
          }),
        ],
      },
    },
  },

  "trader-joe": {
    methodology: "Tracks JOE minted to MasterChef on Avalanche for liquidity mining incentives.",
    breakdownMethodology: {
      "Incentives": "JOE minted from the zero address to MasterChef on Avalanche.",
    },
    chains: {
      [CHAIN.AVAX]: {
        start: "2021-07-03",
        transfers: [
          tokenMint({
            token: "0x6e84a6216ea6dacc71ee8e6b0a5b7322eebc0fdd", // JOE
            to: "0xd6a4f121ca35509af06a0be99093d08462f53052", // MasterChef
            label: "Incentives",
          }),
        ],
      },
    },
  },

  "yieldbasis": {
    methodology: "Tracks YB minted on-demand to the GaugeController when users claim gauge rewards.",
    breakdownMethodology: {
      "Liquidity Incentives": "YB minted from the zero address to the GaugeController on Ethereum.",
    },
    chains: {
      [CHAIN.ETHEREUM]: {
        start: "2025-10-15",
        transfers: [
          tokenMint({
            token: "0x01791f726b4103694969820be083196cc7c045ff", // YB
            to: "0x1be14811a3a06f6af4fa64310a636e1df04c1c21", // GaugeController
            label: "Liquidity Incentives",
          }),
        ],
      },
    },
  },

  "minepea": {
    methodology: "Tracks PEA minted from the zero address directly to GridMining (round emissions).",
    breakdownMethodology: {
      "Mining Emissions": "PEA minted from the zero address to GridMining on Robinhood Chain.",
    },
    chains: {
      [CHAIN.ROBINHOOD]: {
        start: "2026-07-21",
        transfers: [
          tokenMint({
            token: "0xfe177128df8d336caf99f787b72183d1e68ff9c2", // PEA
            to: "0x46d5459f439e64b8cc2d02e89b137608ea5711ce", // GridMining
            label: "Mining Emissions",
          }),
        ],
      },
    },
  },

  "slvr": {
    methodology: "Tracks SLVR minted to the SlvrGridLottery contracts for winning game rounds.",
    breakdownMethodology: {
      "Grid Lottery Rewards": "SLVR minted from the zero address to the SlvrGridLottery contracts on Robinhood Chain.",
    },
    chains: {
      [CHAIN.ROBINHOOD]: {
        start: "2026-07-09",
        transfers: [
          tokenMint({
            token: "0x791229e3ebd6cfdc3d8157f48722684173c29ad9", // SLVR
            to: [
              "0x284eb4016305fa7fbc162fb68f27227271001c7f", // SlvrGridLottery
              "0x8c756b6738bdd687c3376c748c63419be0412fdd", // SlvrGridLottery V1
            ],
            label: "Grid Lottery Rewards",
          }),
        ],
      },
    },
  },

  "flowr": {
    methodology: "Tracks FLOWR minted directly to players when they harvest in the garden game.",
    breakdownMethodology: {
      "Garden Rewards": "FLOWR minted from the zero address on Robinhood Chain, excluding deployer and dev fee mints.",
    },
    chains: {
      [CHAIN.ROBINHOOD]: {
        start: "2026-07-10",
        transfers: [
          tokenMint({
            token: "0x31ef2f4e678b3640a380c5882ae1a73763d138e9", // FLOWR
            excludeTo: [
              "0x04b0aa623a39d3b5b1f98e975d38e27fd97abd14", // deployer
              "0x1dedea13a30e051b39ecf4e32b9d598a0038fcdc", // dev fee
            ],
            label: "Garden Rewards",
          }),
        ],
      },
    },
  },

  "ramses": {
    methodology: "Tracks weekly RAM emissions minted to the Minter contract on HyperEVM.",
    breakdownMethodology: {
      "Emissions": "RAM minted from the zero address to the Minter contract on HyperEVM.",
    },
    chains: {
      [CHAIN.HYPERLIQUID]: {
        start: "2025-11-20",
        transfers: [
          tokenMint({
            token: "0x555570a286f15ebdfe42b66ede2f724aa1ab5555", // RAM
            to: "0x252acc15430a26748ced7376b317e74e250fcf00", // Minter
            label: "Emissions",
          }),
        ],
      },
    },
  },

  "curve": {
    methodology: "Tracks CRV minted by the Minter contract when liquidity providers claim gauge rewards on Ethereum.",
    breakdownMethodology: {
      "Gauge Emissions": "CRV minted from the zero address on Ethereum since the first mining epoch (2020-08-13).",
    },
    chains: {
      [CHAIN.ETHEREUM]: {
        start: "2020-08-13",
        transfers: [
          tokenMint({
            token: "0xd533a949740bb3306d119cc777fa900ba034cd52", // CRV
            label: "Gauge Emissions",
          }),
        ],
      },
    },
  },

  // --- Transfers (Group B) & Mixed ---

  "velodrome": {
    methodology: "Tracks VELO V1 and V2 distributed from the Minters to the Voters each epoch for LP gauge rewards.",
    breakdownMethodology: {
      "LP Gauge Rewards v1": "VELO v1 transferred from the V1 Minter to the V1 Voter on Optimism until legacy gauges were killed on 2026-10-22.",
      "LP Gauge Rewards v2": "VELO v2 transferred from the V2 Minter to the V2 Voter on Optimism until legacy gauges were killed on 2026-10-22.",
    },
    chains: {
      [CHAIN.OPTIMISM]: {
        start: "2022-06-01",
        // All V2 gauges were killed on 2026-10-22 at the Aero launch; Voter returns weekly emissions to Minter after that.
        deadFrom: "2026-10-22",
        transfers: [
          {
            token: "0x3c8b650257cfb5f272f799f5e2b4e65093a11a05", // VELO v1
            priceToken: "0x9560e827af36c94d2ac33a39bce1fe78631088db", // VELO v1 is convertible 1:1 to VELO v2
            from: "0x3460dc71a8863710d1c907b8d9d5dbc053a4102d", // Minter v1
            to: "0x09236cff45047dbee6b921e00704bed6d6b8cf7e", // Voter v1
            label: "LP Gauge Rewards v1",
          },
          {
            token: "0x9560e827af36c94d2ac33a39bce1fe78631088db", // VELO v2
            from: "0x6dc9e1c04ee59ed3531d73a72256c0da46d10982", // Minter v2
            to: "0x41c914ee0c7e1a5edcd0295623e6dc557b5abf3c", // Voter v2
            label: "LP Gauge Rewards v2",
          },
        ],
      },
    },
  },

  "topaz": {
    methodology: "Tracks TOPAZ distributed from the Minter to the Voter contract each epoch for LP gauge rewards.",
    breakdownMethodology: {
      "Gauge Emissions": "TOPAZ transferred from Minter to Voter on BSC.",
    },
    chains: {
      [CHAIN.BSC]: {
        start: "2026-05-17",
        transfers: [
          {
            token: "0xdf002282c1474c9592780618adda7eaa99998abd", // TOPAZ
            from: "0x606794d37991a426a189fd9fa8664d339a77f8ae", // Minter
            to: "0x2f80f810a114223ac69e34e84e735cad515dad67", // Voter
            label: "Gauge Emissions",
          },
        ],
      },
    },
  },

  "hybra": {
    methodology: "Tracks HYBR routed from the Minter to the GaugeManager for LP gauge rewards.",
    breakdownMethodology: {
      "LP Gauge Rewards": "HYBR transferred from Minter to GaugeManager on HyperEVM.",
    },
    chains: {
      [CHAIN.HYPERLIQUID]: {
        start: "2025-11-17",
        transfers: [
          {
            token: "0x067b0c72aa4c6bd3bfefff443c536dcd6a25a9c8", // HYBR
            from: "0xa8265e40e4cdf6db345861f4fcb75f9cc63e149b", // Minter
            to: "0x742caa5ba7c92ca6cfebfd0e73c21739b3b65d5e", // GaugeManager
            label: "LP Gauge Rewards",
          },
        ],
      },
    },
  },

  "pharaoh-v3": {
    methodology: "Tracks weekly PHAR emissions transferred from the Minter to the Voter contract for LP gauge rewards on Avalanche.",
    breakdownMethodology: {
      "V3 Emissions": "PHAR transferred from Minter to Voter on Avalanche.",
    },
    chains: {
      [CHAIN.AVAX]: {
        start: "2025-10-16",
        transfers: [
          {
            token: "0x13a466998ce03db73abc2d4df3bbd845ed1f28e7", // PHAR
            from: "0xd23f124bbbc958bcddc0ce624042b48154222fde", // Minter
            to: "0x922b9ca8e2207bfb850b6ff647c054d4b58a2aa7", // Voter
            label: "V3 Emissions",
          },
        ],
      },
    },
  },

  "up": {
    methodology: "Tracks UP released from the Voter contract to LP gauges each epoch (excluding burned excess emissions).",
    breakdownMethodology: {
      "Gauge Emissions Released": "UP transferred out of the Voter contract on Robinhood Chain, excluding burns to the zero address.",
    },
    chains: {
      [CHAIN.ROBINHOOD]: {
        start: "2026-07-10",
        transfers: [
          {
            token: "0x57c0e45cb534413d1c20a4240955d6bb250bb4f1", // UP
            from: "0x7f749fdd351c1ceed82d76d7699cb631eb8332a7", // Voter
            excludeTo: [ZERO_ADDRESS],
            label: "Gauge Emissions Released",
          },
        ],
      },
    },
  },

  "compound": {
    methodology: "Tracks COMP dripped from the Reservoir contract into the Comptroller for liquidity mining rewards.",
    breakdownMethodology: {
      "Liquidity Mining": "COMP transferred from the Reservoir to the Comptroller on Ethereum.",
    },
    chains: {
      [CHAIN.ETHEREUM]: {
        start: "2020-06-15",
        transfers: [
          {
            token: "0xc00e94cb662c3520282e6f5717214004a7f26888", // COMP
            from: "0x2775b1c75658be0f640272ccb8c72ac986009e38", // Reservoir
            to: "0x3d9819210a31b4961b30ef54be2aed79b9c9cd3b", // Comptroller
            label: "Liquidity Mining",
          },
        ],
      },
    },
  },

  "cow-protocol": {
    methodology: "Tracks COW transfers from the DAO treasury to solver rewards and LP incentive addresses.",
    breakdownMethodology: {
      "Solver Rewards": "COW transferred from the DAO treasury to the solver rewards address on Ethereum.",
      "LP Incentives": "COW transferred from the DAO treasury to known LP incentive addresses on Ethereum.",
    },
    chains: {
      [CHAIN.ETHEREUM]: {
        start: "2022-03-10",
        transfers: [
          {
            token: "0xdef1ca1fb7fbcdc777520aa7f396b4e015f497ab", // COW
            from: "0xca771eda0c70aa7d053ab1b25004559b918fe662", // DAO treasury
            to: "0xa03be496e67ec29bc62f01a428683d7f9c204930", // solver rewards
            label: "Solver Rewards",
          },
          {
            token: "0xdef1ca1fb7fbcdc777520aa7f396b4e015f497ab", // COW
            from: "0xca771eda0c70aa7d053ab1b25004559b918fe662", // DAO treasury
            to: [
              "0xc38c5f97b34e175ffd35407fc91a937300e33860", // LP incentives 1
              "0xa8193e38c17e879cac6cdbb996e49bc24ad65c7c", // LP incentives 2
            ],
            label: "LP Incentives",
          },
        ],
      },
    },
  },

  "abracadabra": {
    methodology: "Tracks SPELL minted for farming/bribe incentives and team treasury distributions to Curve farming contracts.",
    breakdownMethodology: {
      "SPELL Emissions": "SPELL minted from the zero address on Ethereum, excluding team, IDO, and burn address mints.",
      "Curve Incentives": "SPELL transferred from the team treasury to the Curve MIM pool and Curve gauges bridge on Ethereum.",
    },
    chains: {
      [CHAIN.ETHEREUM]: {
        start: "2021-05-17",
        transfers: [
          tokenMint({
            token: "0x090185f2135308bad17527004364ebcc2d37e5f6", // SPELL
            excludeTo: [
              "0x090185f2135308bad17527004364ebcc2d37e5f6", // burn / self
              "0x5a7c5505f3cfb9a0d9a8493ec41bf27ee48c406d", // team wallet (legacy, until 2022-03-09)
              "0xdf2c270f610dc35d8ffda5b453e74db5471e126b", // treasury multisig (replaced team wallet on 2022-03-16)
              "0x8a7f7c5b556b1298a74c0e89df46eba117a2f6c1", // IDO wallet
            ],
            label: "SPELL Emissions",
          }),
          {
            token: "0x090185f2135308bad17527004364ebcc2d37e5f6", // SPELL
            from: [
              "0x5a7c5505f3cfb9a0d9a8493ec41bf27ee48c406d", // team wallet
              "0xdf2c270f610dc35d8ffda5b453e74db5471e126b", // treasury multisig
            ],
            to: [
              "0xd8b712d29381748db89c36bca0138d7c75866ddf", // Curve MIM pool
              "0x7893bbb46613d7a4fbcc31dab4c9b823ffee1026", // Curve gauge bridge
            ],
            label: "Curve Incentives",
          },
        ],
      },
    },
  },

  "frax-share": {
    methodology: "Tracks FXS outflows from the community treasury used for gauge emissions, grants, and incentive programs.",
    breakdownMethodology: {
      "Community Treasury Outflows": "FXS transferred out of the community treasury (0x6327...0b4A1) on Ethereum.",
    },
    chains: {
      [CHAIN.ETHEREUM]: {
        start: "2020-12-20",
        transfers: [
          {
            token: "0x3432b6a60d23ca0dfca7761b7ab56459d9c964d0", // FXS
            from: "0x63278bf9acdfc9fa65cfa2940b89a34adfbcb4a1", // community treasury
            label: "Community Treasury Outflows",
          },
        ],
      },
    },
  },

  "jones-dao": {
    methodology: "Tracks JONES token outflows from the operations multisig used for incentives and operations.",
    breakdownMethodology: {
      "Operations & Incentives": "JONES transferred from the treasury wallet on Arbitrum, excluding public sale, airdrop, deployer, and burn transfers.",
    },
    chains: {
      [CHAIN.ARBITRUM]: {
        start: "2022-01-23",
        transfers: [
          {
            token: "0x10393c20975cf177a3513071bc110f7962cd67da", // JONES
            from: "0xfa82f1ba00b0697227e2ad6c668abb4c50ca0b1f", // treasury
            excludeTo: [
              "0x5a81abb52d96241d15d8b2bdcd76034e4119829b", // public sale
              "0x5444c71cdd5ed85b6d51a297175bf71914e7944d", // airdrop
              "0x4817ca4df701d554d78aa3d142b62c162c682ee1", // deployer
              "0xa506a382cb553d72ec10891789f59d3e5ae92207", // deployer pass-through
              ZERO_ADDRESS,
            ],
            label: "Operations & Incentives",
          },
        ],
      },
    },
  },

  "aerodrome": {
    methodology: "Tracks AERO distributed from the Minter to the Voter contract each epoch for LP gauge rewards.",
    breakdownMethodology: {
      "LP Gauge Rewards": "AERO transferred from Minter to Voter on Base until legacy gauges were killed on 2026-10-22.",
    },
    chains: {
      [CHAIN.BASE]: {
        start: "2023-08-29",
        // All legacy gauges were killed on 2026-10-22 at the Aero launch; Voter returns weekly emissions to Minter after that.
        deadFrom: "2026-10-22",
        transfers: [
          {
            token: "0x940181a94a35a4569e4529a3cdfb74e38fd98631", // AERO
            from: "0xeb018363f0a9af8f91f06fee6613a751b2a33fe5", // Minter
            to: "0x16613524e02ad97edfef371bc883f2f5d6c480a5", // Voter
            label: "LP Gauge Rewards",
          },
        ],
      },
    },
  },

  "convex": {
    methodology: "Tracks CVX minted pro-rata for Curve LP rewards and CVX distributed via MasterChef LP farming.",
    breakdownMethodology: {
      "Curve LP Reward Mints": "CVX minted from the zero address when Curve LPs claim CRV rewards through Convex Booster (excludes deployer pre-mint).",
      "MasterChef LP Farming": "CVX transferred from MasterChef to LP farmers and reward pools (excludes ChefRewardHook routing to cvxCRV staking).",
    },
    chains: {
      [CHAIN.ETHEREUM]: {
        start: "2021-05-17",
        transfers: [
          tokenMint({
            token: "0x4e3fbd56cd56c3e72c1403e103b45db9da5b9d2b", // CVX
            excludeTo: ["0x947b7742c403f20e5faccdac5e092c943e7d0277"], // deployer pre-mint
            label: "Curve LP Reward Mints",
          }),
          {
            token: "0x4e3fbd56cd56c3e72c1403e103b45db9da5b9d2b", // CVX
            from: "0x5f465e9fcffc217c5849906216581a657cd60605", // MasterChef
            excludeTo: [
              "0x973c2f122dbfa2867e6f7a05d329414bff43eaea", // ChefRewardHook -> CvxDistribution
              "0x5e2706946c2be55b038f4a0475cb7b19f5a67897", // ChefRewardHook -> TreasuryFunds sweep (2022-04-28)
            ],
            label: "MasterChef LP Farming",
          },
        ],
      },
    },
  },

  "lido": {
    methodology: "Tracks LDO token distributions from known treasury and incentive wallets across Ethereum, Optimism, and Arbitrum.",
    breakdownMethodology: {
      "Ethereum Incentives": "LDO transferred from 9 Lido treasury/incentive wallets on Ethereum, excluding inter-wallet, bridge, and burn transfers.",
      "Optimism Incentives": "LDO transferred from the Lido incentive wallet on Optimism, excluding inter-wallet, bridge, and burn transfers.",
      "Arbitrum Incentives": "LDO transferred from the Lido incentive wallet on Arbitrum, excluding inter-wallet, bridge, and burn transfers.",
    },
    chains: {
      [CHAIN.ETHEREUM]: {
        start: "2021-01-05",
        transfers: [
          {
            token: "0x5a98fcbea516cf06857215779fd812ca3bef1b32", // LDO
            from: LIDO_ETH_SOURCES,
            excludeTo: LIDO_EXCLUSIONS,
            label: "Ethereum Incentives",
          },
        ],
      },
      [CHAIN.OPTIMISM]: {
        transfers: [
          {
            token: "0xfdb794692724153d1488ccdbe0c56c252596735f", // LDO
            from: LIDO_OP_SOURCE,
            excludeTo: LIDO_EXCLUSIONS,
            label: "Optimism Incentives",
          },
        ],
      },
      [CHAIN.ARBITRUM]: {
        transfers: [
          {
            token: "0x13ad51ed4f1b7e9dc168d8a00cb3f4ddd85efa60", // LDO
            from: LIDO_ARB_SOURCE,
            excludeTo: LIDO_EXCLUSIONS,
            label: "Arbitrum Incentives",
          },
        ],
      },
    },
  },

  "fluid": {
    methodology: "Tracks net FLUID outflows from the DAO treasury used for farming incentives and ecosystem grants.",
    breakdownMethodology: {
      "DAO Treasury Incentives": "Net FLUID outflows from the DAO treasury on Ethereum. Inflows from buybacks or returns are subtracted; inflows from genesis airdrop distributors are excluded to avoid double-counting.",
    },
    // Buyback inflows into the DAO treasury can exceed incentive outflows on a given day.
    allowNegativeValue: true,
    chains: {
      [CHAIN.ETHEREUM]: {
        start: "2021-06-16",
        transfers: [
          {
            token: FLUID_TOKEN,
            from: FLUID_DAO_TREASURY,
            label: "DAO Treasury Incentives",
          },
          {
            token: FLUID_TOKEN,
            to: FLUID_DAO_TREASURY,
            excludeFrom: FLUID_AIRDROP_DISTRIBUTORS,
            subtract: true,
            label: "DAO Treasury Incentives",
          },
        ],
      },
    },
  },

  "stargate": {
    methodology: "Tracks STG distributed to LP farms via Stargate LPStaking contracts across Ethereum, BSC, Polygon, and Arbitrum.",
    breakdownMethodology: {
      "LP Rewards": "STG transferred from Stargate LPStaking contracts to liquidity providers.",
    },
    chains: {
      [CHAIN.ETHEREUM]: {
        start: "2022-03-17",
        transfers: [
          {
            token: "0xaf5191b0de278c7286d6c7cc6ab6bb8a73ba2cd6", // STG
            from: "0xb0d502e938ed5f4df2e681fe6e419ff29631d62b", // LPStaking
            label: "LP Rewards",
          },
        ],
      },
      [CHAIN.BSC]: {
        start: "2022-03-17",
        transfers: [
          {
            token: "0xb0d502e938ed5f4df2e681fe6e419ff29631d62b", // STG
            from: "0x3052a0f6ab15b4ae1df39962d5ddefaca86dab47", // LPStaking
            label: "LP Rewards",
          },
        ],
      },
      [CHAIN.POLYGON]: {
        start: "2022-03-17",
        transfers: [
          {
            token: "0x2f6f07cdcf3588944bf4c42ac74ff24bf56e7590", // STG
            from: "0x8731d54e9d02c286767d56ac03e8037c07e01e98", // LPStaking
            label: "LP Rewards",
          },
        ],
      },
      [CHAIN.ARBITRUM]: {
        start: "2022-03-17",
        transfers: [
          {
            token: "0x6694340fc020c5e6b96567843da2df01b2ce1eb6", // STG
            from: [
              "0xea8dfee1898a7e0a59f7527f076106d7e44c2176", // LPStaking
              "0x3052a0f6ab15b4ae1df39962d5ddefaca86dab47", // LPStakingTime
            ],
            label: "LP Rewards",
          },
        ],
      },
    },
  },

  "geodnet": {
    methodology: "Tracks GEOD mining incentives transferred out of the mining rewards distribution wallet on Polygon.",
    breakdownMethodology: {
      "Mining Rewards": "GEOD transferred out of the mining rewards wallet on Polygon.",
    },
    chains: {
      [CHAIN.POLYGON]: {
        start: "2023-02-01",
        transfers: [
          {
            token: "0xac0f66379a6d7801d7726d5a943356a172549adb", // GEOD
            from: "0x8FB9dd00B9a3D893dA96d444817d0b77330d5478", // Mining rewards wallet
            label: "Mining Rewards",
          },
        ],
      },
    },
  },

  "venus": {
    methodology: "Tracks XVS incentives distributed from the Venus Comptroller on BNB Chain.",
    breakdownMethodology: {
      "Incentives": "XVS transferred out of the Venus Comptroller on BNB Chain (excluding transfers to VTreasury).",
    },
    chains: {
      [CHAIN.BSC]: {
        start: "2020-11-23",
        transfers: [
          {
            token: "0xcf6bb5389c92bdda8a3747ddb454cb7a64626c63", // XVS
            from: "0xfd36e2c2a6789db23113685031d7f16329158384", // Comptroller
            excludeTo: ["0xf322942f644a996a617bd29c16bd7d231d9f35e9"], // VTreasury
            label: "Incentives",
          },
        ],
      },
    },
  },
};

const protocols: Record<string, any> = {};
for (const [slug, config] of Object.entries(configs)) {
  protocols[slug] = tokenTransferIncentivesExport(config);
}

export const { protocolList, getAdapter } = createFactoryExports(protocols);
