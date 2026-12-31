import { ethers } from "ethers";
import { FetchOptions, ProtocolType, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

const BLOCK_REWARD_CONTROLLER = "0x1ae7dd7ae06f6c58b4524d9c1f816094b1bccd8e";
const BGT = "0x656b95e550c07a9ffe548bd4085c72418ceb1dba";
// Last BGT mint: 2026-07-08 16:00:03 UTC. After this fork, block rewards are paid directly in BERA.
const BGT_END_TIMESTAMP = 1783526403;

const TRANSFER_ABI = "event Transfer(address indexed from, address indexed to, uint256 value)";
const TRANSFER_TOPIC = ethers.id("Transfer(address,address,uint256)");
const ZERO_TOPIC = ethers.ZeroHash;
const BLOCK_REWARD_PROCESSED_ABI =
  "event BlockRewardProcessed(bytes indexed pubkey, uint64 nextTimestamp, uint256 baseRate, uint256 rewardRate)";

const LABEL_VALIDATOR_BASE_RATE = "Validator Base Rate";
const LABEL_REWARD_VAULTS = "Reward Vault Emissions";

const fetch = async (options: FetchOptions) => {
  const dailyTokenIncentives = options.createBalances();

  const [bgtBurnLogs, rewardLogs] = await Promise.all([
    // Pre-fork BGT (and any lingering post-fork BGT) becomes BERA 1:1 upon redemption (burn to 0x0)
    options.getLogs({
      target: BGT,
      eventAbi: TRANSFER_ABI,
      topics: [TRANSFER_TOPIC, null, ZERO_TOPIC],
    }),
    options.getLogs({
      target: BLOCK_REWARD_CONTROLLER,
      eventAbi: BLOCK_REWARD_PROCESSED_ABI,
    }),
  ]);

  let preForkBaseRate = 0n;
  let preForkRewardRate = 0n;
  for (const log of rewardLogs) {
    const baseRate = BigInt(log.baseRate);
    const rewardRate = BigInt(log.rewardRate);
    if (Number(log.nextTimestamp) <= BGT_END_TIMESTAMP) {
      preForkBaseRate += baseRate;
      preForkRewardRate += rewardRate;
    } else {
      // Post-fork block rewards are paid directly in BERA
      if (baseRate > 0n) {
        dailyTokenIncentives.addGasToken(baseRate, LABEL_VALIDATOR_BASE_RATE);
      }
      if (rewardRate > 0n) {
        dailyTokenIncentives.addGasToken(rewardRate, LABEL_REWARD_VAULTS);
      }
    }
  }

  let bgtRedeemed = 0n;
  for (const log of bgtBurnLogs) {
    bgtRedeemed += BigInt(log.value);
  }

  if (bgtRedeemed > 0n) {
    const preForkTotal = preForkBaseRate + preForkRewardRate;
    if (preForkTotal > 0n) {
      const validatorPart = (bgtRedeemed * preForkBaseRate) / preForkTotal;
      const vaultPart = bgtRedeemed - validatorPart;
      if (validatorPart > 0n) {
        dailyTokenIncentives.addGasToken(validatorPart, LABEL_VALIDATOR_BASE_RATE);
      }
      if (vaultPart > 0n) {
        dailyTokenIncentives.addGasToken(vaultPart, LABEL_REWARD_VAULTS);
      }
    } else {
      // Post-fork lingering BGT redemptions attributed to Reward Vault Emissions
      dailyTokenIncentives.addGasToken(bgtRedeemed, LABEL_REWARD_VAULTS);
    }
  }

  return { dailyTokenIncentives };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  protocolType: ProtocolType.CHAIN,
  fetch,
  chains: [CHAIN.BERACHAIN],
  start: "2025-02-06",
  methodology: {
    TokenIncentives:
      "Tracks BERA created by Berachain block rewards: BGT redemptions (1:1 BGT burns to BERA) before the July 2026 fork and direct BERA baseRate/rewardRate block rewards via BlockRewardProcessed after the fork.",
  },
  breakdownMethodology: {
    TokenIncentives: {
      [LABEL_VALIDATOR_BASE_RATE]:
        "Before the July 2026 fork, BGT redemptions weighted by the validator base rate share of BlockRewardProcessed emissions. After the fork, the baseRate field from BlockRewardProcessed paid directly in BERA.",
      [LABEL_REWARD_VAULTS]:
        "Before the July 2026 fork, BGT redemptions weighted by the reward vault share of BlockRewardProcessed emissions. After the fork, the rewardRate field from BlockRewardProcessed paid directly in BERA.",
    },
  },
};

export default adapter;
