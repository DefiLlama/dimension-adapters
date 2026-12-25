import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { addMerklCampaignIncentives } from "../helpers/incentives/merkl";

const MORPHO_PRICE_TOKEN = "ethereum:0x58d97b57bb95320f9a05dc918aef65434969c2b2";

// Legacy pre-Merkl Universal Rewards Distributors (disjoint from Merkl's 0x3ef3d8ba distributor)
const LEGACY_URDS = [
  "0x330eefa8a787552dc5cad3c3ca644844b1e61ddb",
  "0x5400dbb270c956e8985184335a1c62aca6ce1333",
  "0x678ddc1d07eaa166521325394cdeb1e4c086df43",
];
const URD_CLAIMED_ABI =
  "event Claimed(address indexed account, address indexed reward, uint256 amount)";

const LABEL_URD = "URD Claims";
const LABEL_MERKL = "Merkl Campaigns";

const chainConfig: Record<
  string,
  {
    chainId: number;
    token: string;
    urdTokens?: string[];
    start?: string;
  }
> = {
  [CHAIN.ETHEREUM]: {
    chainId: 1,
    token: "0x58d97b57bb95320f9a05dc918aef65434969c2b2", // MORPHO
    urdTokens: [
      "0x58d97b57bb95320f9a05dc918aef65434969c2b2", // wrapped / canonical MORPHO
      "0x9d03bb2092270648d7480049d0e58d2fcf0e5123", // legacy MORPHO
      "0x9994e35db50125e0df82e4c2dde62496ce330999", // legacy non-transferable MORPHO
    ],
    start: "2024-11-20",
  },
  [CHAIN.BASE]: {
    chainId: 8453,
    token: "0xbaa5cc21fd487b8fcc2f632f3f4e8d37262a0842", // MORPHO
    urdTokens: ["0xbaa5cc21fd487b8fcc2f632f3f4e8d37262a0842"],
    start: "2024-11-20",
  },
  [CHAIN.ARBITRUM]: {
    chainId: 42161,
    token: "0x40bd670a58238e6e230c430bbb5ce6ec0d40df48", // MORPHO
    urdTokens: ["0x40bd670a58238e6e230c430bbb5ce6ec0d40df48"],
  },
  [CHAIN.KATANA]: {
    chainId: 747474,
    token: "0x1e5efca3d0db2c6d5c67a4491845c43253eb9e4e", // MORPHO
  },
};

const fetch = async (options: FetchOptions) => {
  const dailyTokenIncentives = options.createBalances();
  const { chainId, token, urdTokens } = chainConfig[options.chain];

  if (urdTokens?.length) {
    const allowedRewards = new Set(urdTokens.map((t) => t.toLowerCase()));
    const logs = await options.getLogs({
      targets: LEGACY_URDS,
      eventAbi: URD_CLAIMED_ABI,
    });

    for (const log of logs) {
      if (!allowedRewards.has(String(log.reward).toLowerCase())) continue;
      const amount = BigInt(log.amount);
      if (amount > 0n) {
        dailyTokenIncentives.add(MORPHO_PRICE_TOKEN, amount, LABEL_URD, { skipChain: true });
      }
    }
  }

  // DAO-only Merkl campaigns (creatorTag=morpho) to exclude third-party MORPHO campaigns
  await addMerklCampaignIncentives(options, dailyTokenIncentives, {
    chainId,
    token,
    creatorTag: "morpho",
    priceToken: MORPHO_PRICE_TOKEN,
    label: LABEL_MERKL,
  });

  return { dailyTokenIncentives };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  methodology: {
    TokenIncentives:
      "Tracks MORPHO incentives claimed from legacy Universal Rewards Distributors and DAO-funded Merkl campaigns across Ethereum, Base, Arbitrum, and Katana.",
  },
  breakdownMethodology: {
    TokenIncentives: {
      [LABEL_URD]:
        "MORPHO claimed via Claimed events from legacy pre-Merkl Universal Rewards Distributors.",
      [LABEL_MERKL]:
        "MORPHO distributed via DAO-only Merkl campaigns (creatorTag=morpho), attributed pro-rata over each campaign's active duration.",
    },
  },
};

export default adapter;
