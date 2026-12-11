import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// Canonical Ethereum SILO used for pricing across all chains
const SILO_PRICE_TOKEN = "ethereum:0x6f80310ca7f2c654691d1383149fa1a57d8ab1f8";

const REWARDS_CLAIMED_ABI =
  "event RewardsClaimed(address indexed user, address indexed to, address indexed claimer, uint256 amount)";
const TRANSFER_ABI = "event Transfer(address indexed from, address indexed to, uint256 value)";
// Hedgey Finance vesting claim event emitted on Arbitrum
const HEDGEY_CLAIM_TOPIC = "0x18ee3c31d4863a37e1b4563022fa292ed3f955a41fe1e49a2e8da1b986430e20";

const LABEL_ETH = "Ethereum Rewards";
const LABEL_ARB = "Arbitrum Rewards";
const LABEL_ARB_HEDGEY = "Arbitrum Hedgey Claims";
const LABEL_BASE = "Base Rewards";
const LABEL_OP = "Optimism Rewards";

const chainConfig: Record<
  string,
  {
    label: string;
    rewardContracts: string[];
    hedgeyContract?: string;
    siloToken?: string;
  }
> = {
  [CHAIN.ETHEREUM]: {
    label: LABEL_ETH,
    rewardContracts: [
      "0x6c1603ab6cecf89dd60c24530dde23f97da3c229",
      "0x4999873bf8741bfffb0ec242aaaa7ef1fe74fce8",
    ],
  },
  [CHAIN.ARBITRUM]: {
    label: LABEL_ARB,
    rewardContracts: ["0xbdbbf747402653a5ad6f6b8c49f2e8dcec37facf"],
    hedgeyContract: "0xe9c01f928296359ba1d0ad1000cc9bf972cb0026",
    siloToken: "0x0341c0c0ec423328621788d4854119b97f44e391",
  },
  [CHAIN.BASE]: {
    label: LABEL_BASE,
    rewardContracts: ["0x626e6a8d4eb33d77a8b631abfe2e98da69e3100e"],
  },
  [CHAIN.OPTIMISM]: {
    label: LABEL_OP,
    rewardContracts: ["0x847d9420643e117798e803d9c5f0e406277cb622"],
  },
};

const fetch = async (options: FetchOptions) => {
  const dailyTokenIncentives = options.createBalances();
  const { label, rewardContracts, hedgeyContract, siloToken } = chainConfig[options.chain];

  const claimLogs = await options.getLogs({
    targets: rewardContracts,
    eventAbi: REWARDS_CLAIMED_ABI,
  });

  for (const log of claimLogs) {
    const amount = BigInt(log.amount);
    if (amount > 0n) {
      dailyTokenIncentives.add(SILO_PRICE_TOKEN, amount, label, { skipChain: true });
    }
  }

  if (hedgeyContract && siloToken) {
    const hedgeyLogs = await options.getLogs({
      target: hedgeyContract,
      topics: [HEDGEY_CLAIM_TOPIC],
      onlyArgs: false,
    });

    if (hedgeyLogs.length) {
      const hedgeyTxs = new Set(hedgeyLogs.map((l: any) => String(l.transactionHash).toLowerCase()));
      const transferLogs = await options.getLogs({
        target: siloToken,
        eventAbi: TRANSFER_ABI,
        onlyArgs: false,
      });

      for (const log of transferLogs) {
        if (!hedgeyTxs.has(String(log.transactionHash).toLowerCase())) continue;
        const value = BigInt(log.args.value);
        if (value > 0n) {
          dailyTokenIncentives.add(SILO_PRICE_TOKEN, value, LABEL_ARB_HEDGEY, { skipChain: true });
        }
      }
    }
  }

  return { dailyTokenIncentives };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: Object.keys(chainConfig),
  methodology: {
    TokenIncentives:
      "Tracks SILO rewards claimed from SiloIncentivesController contracts across Ethereum, Arbitrum, Base, and Optimism, plus Hedgey vesting claims on Arbitrum.",
  },
  breakdownMethodology: {
    TokenIncentives: {
      [LABEL_ETH]:
        "Tracks RewardsClaimed events from Silo incentive contracts on Ethereum.",
      [LABEL_ARB]:
        "Tracks RewardsClaimed events from SiloIncentivesController on Arbitrum.",
      [LABEL_ARB_HEDGEY]:
        "Tracks SILO token claims from Hedgey Finance vesting contracts on Arbitrum.",
      [LABEL_BASE]:
        "Tracks RewardsClaimed events from SiloIncentivesController on Base.",
      [LABEL_OP]:
        "Tracks RewardsClaimed events from SiloIncentivesController on Optimism.",
    },
  },
};

export default adapter;
