import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { addMerklCampaignIncentives } from "../helpers/incentives/merkl";

// Historical V2 LP staking contracts (Sept 18 - Nov 17, 2020; 5M UNI per pool)
const V2_STAKING_CONTRACTS = [
  "0x6c3e4cb2e96b01f4b866965a91ed4437839a121a", // ETH-USDT
  "0x7fba4b8dc5e7616e59622806932dbea72537a56b", // ETH-USDC
  "0xa1484c3aa22a66c62b77e0ae78e15258bd0cb711", // ETH-DAI
  "0xca35e32e7926b96a9988f61d510e038108d8068e", // ETH-WBTC
];
const REWARD_PAID_ABI = "event RewardPaid(address indexed user, uint256 reward)";

const UNI_ETH = "0x1f9840a85d5af5bf1d1762f925bdaddc4201f984";
const UNI_PRICE_TOKEN = `ethereum:${UNI_ETH}`;

const LABEL_V2_STAKING = "V2 LP Staking Rewards";
const LABEL_MERKL = "Merkl Campaigns";

const chainConfig: Record<string, { chainId: number; token?: string; start: string }> = {
  [CHAIN.ETHEREUM]: {
    chainId: 1,
    token: UNI_ETH,
    start: "2020-09-18",
  },
  [CHAIN.UNICHAIN]: {
    chainId: 130,
    start: "2025-04-04",
  },
  [CHAIN.ARBITRUM]: {
    chainId: 42161,
    token: "0xfa7f8980b0f1e64a2062791cc3b0871572f1f7f0",
    start: "2024-07-15",
  },
  [CHAIN.BASE]: {
    chainId: 8453,
    token: "0xc3de830ea07524a0761646a6a4e4be0e114a3c83",
    start: "2024-04-25",
  },
  [CHAIN.BSC]: {
    chainId: 56,
    token: "0xbf5140a22578168fd562dccf235e5d43a02ce9b1",
    start: "2024-07-04",
  },
  [CHAIN.ERA]: {
    chainId: 324,
    start: "2024-06-13",
  },
  [CHAIN.SEI]: {
    chainId: 1329,
    start: "2024-07-01",
  },
  [CHAIN.ROBINHOOD]: {
    chainId: 4663,
    start: "2026-08-06",
  },
  [CHAIN.XDAI]: {
    chainId: 100,
    start: "2024-09-09",
  },
  [CHAIN.SONIC]: {
    chainId: 146,
    token: "0x2fb960611bdc322a9a4a994252658cae9fe2eea1",
    start: "2025-01-23",
  },
  [CHAIN.POLYGON_ZKEVM]: {
    chainId: 1101,
    start: "2024-08-01",
  },
  [CHAIN.LINEA]: {
    chainId: 59144,
    token: "0x636b22bc471c955a8db60f28d4795066a8201fa3",
    start: "2024-04-17",
  },
  [CHAIN.MANTA]: {
    chainId: 169,
    token: "0x4220e94f507dc9e14169cfa0f2912463ace8c8ff",
    start: "2024-05-22",
  },
  [CHAIN.CELO]: {
    chainId: 42220,
    token: "0xee571697998ec64e32b57d754d700c4dda2f2a0e",
    start: "2025-04-23",
  },
  [CHAIN.TAIKO]: {
    chainId: 167000,
    start: "2024-06-12",
  },
  [CHAIN.MANTLE]: {
    chainId: 5000,
    start: "2024-07-04",
  },
  [CHAIN.SCROLL]: {
    chainId: 534352,
    token: "0x434cda25e8a2ca5d9c1c449a8cb6bcbf719233e8",
    start: "2024-04-11",
  },
  [CHAIN.MOONBEAM]: {
    chainId: 1284,
    start: "2024-06-21",
  },
  [CHAIN.BLAST]: {
    chainId: 81457,
    token: "0x49d05c1d089098afe9bbaee7712a8817614911fa",
    start: "2024-04-02",
  },
};

const fetch = async (options: FetchOptions) => {
  const dailyTokenIncentives = options.createBalances();
  const { chainId, token } = chainConfig[options.chain];

  if (options.chain === CHAIN.ETHEREUM) {
    const logs = await options.getLogs({
      targets: V2_STAKING_CONTRACTS,
      eventAbi: REWARD_PAID_ABI,
    });

    for (const log of logs) {
      const reward = BigInt(log.reward);
      if (reward > 0n) {
        dailyTokenIncentives.add(UNI_ETH, reward, LABEL_V2_STAKING);
      }
    }
  }

  if (token) {
    await addMerklCampaignIncentives(options, dailyTokenIncentives, {
      chainId,
      token,
      tokenSymbol: "UNI",
      priceToken: UNI_PRICE_TOKEN,
      label: LABEL_MERKL,
    });
  }

  // Many non-Ethereum Merkl campaigns (Unichain, zkSync Era, BSC, newer Base/Arbitrum, etc.)
  // settle UNI rewards on Ethereum mainnet.
  if (chainId !== 1) {
    await addMerklCampaignIncentives(options, dailyTokenIncentives, {
      chainId,
      rewardTokenChainId: 1,
      token: UNI_ETH,
      tokenSymbol: "UNI",
      priceToken: UNI_PRICE_TOKEN,
      label: LABEL_MERKL,
    });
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
      "Tracks UNI liquidity mining rewards from historical V2 LP staking contracts on Ethereum and Merkl campaigns across all incentivized Uniswap chains.",
  },
  breakdownMethodology: {
    TokenIncentives: {
      [LABEL_V2_STAKING]:
        "UNI claimed via RewardPaid events from the 4 Uniswap V2 LP staking contracts on Ethereum.",
      [LABEL_MERKL]:
        "UNI distributed via Merkl campaigns (both local-chain and Ethereum-settled), attributed pro-rata over each campaign's active duration.",
    },
  },
};

export default adapter;
