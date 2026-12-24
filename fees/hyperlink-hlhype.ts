import { parseUnits } from "ethers";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";
import { httpPost } from "../utils/fetchURL";

// Official contract addresses: https://docs.hyperlink.xyz/security/smart-contracts
// Staking docs (0% staking/unstaking fee, 100% of rewards accrue to hlHYPE): https://docs.hyperlink.xyz/more/staking
// Companion HyperEVM contracts:
//   HLHYPE token:        0xBee62d1b61Af920098873BD0336b46a5EFdC0E83
//   StakingVault:        0x4325Bb2dDe712Fc1A8cE304dc05DbC932Adb77DE
//   StakingVaultManager: 0xC445ba9b8E27e083889Ee4ac2ed3415E4BC675f6
// HyperlinkTokenRelay delegates all HYPE backing hlHYPE on HyperCore; its HyperCore delegated
// balance matches StakingVaultManager.totalBalance() (which reads HyperCore precompiles and
// cannot be queried at historical HyperEVM blocks).
const HYPERLINK_TOKEN_RELAY = "0x47472cD62C99b8b5Ce7e84e733515133e9AEC0bD";
const HYPERLIQUID_INFO_API = "https://api.hyperliquid.xyz/info";

const LABEL_STAKING_REWARDS_TO_HOLDERS = "Staking Rewards To hlHYPE Holders";

interface DelegatorReward {
  time: number; // milliseconds
  source: string;
  totalAmount: string; // HYPE decimal string (8 decimals on HyperCore)
}

const fetch = async (options: FetchOptions) => {
  const rewards: DelegatorReward[] = await httpPost(HYPERLIQUID_INFO_API, {
    type: "delegatorRewards",
    user: HYPERLINK_TOKEN_RELAY,
  });

  if (!Array.isArray(rewards) || !rewards.length) {
    throw new Error("hyperlink-hlhype: no delegator rewards returned from Hyperliquid info API");
  }

  const fromMs = options.fromTimestamp * 1000;
  const toMs = options.toTimestamp * 1000;
  const latestRewardMs = rewards.reduce((max, r) => Math.max(max, r.time), 0);

  if (fromMs > latestRewardMs) {
    throw new Error(`hyperlink-hlhype: no HyperCore reward distribution yet for ${options.dateString}`);
  }

  const dailyFees = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  for (const reward of rewards) {
    if (reward.source !== "delegation") continue;
    if (reward.time >= fromMs && reward.time < toMs) {
      const amountWei = parseUnits(reward.totalAmount, 18);
      dailyFees.addGasToken(amountWei, METRIC.STAKING_REWARDS);
      dailySupplySideRevenue.addGasToken(amountWei, LABEL_STAKING_REWARDS_TO_HOLDERS);
    }
  }

  return {
    dailyFees,
    dailyRevenue: 0, // HyperLink charges no staking, unstaking, or performance fee on hlHYPE
    dailyProtocolRevenue: 0,
    dailySupplySideRevenue,
  };
};

const methodology = {
  Fees: "HYPE staking rewards earned on HyperCore by HYPE delegated through HyperLink's hlHYPE vault, after validator commissions. Excludes HyperLink perp and spot trading fees.",
  Revenue: "None. HyperLink charges no staking, unstaking, or reward commission on hlHYPE.",
  ProtocolRevenue: "None. HyperLink charges no staking, unstaking, or reward commission on hlHYPE, so all net staking rewards accrue to hlHYPE holders.",
  SupplySideRevenue: "All HYPE staking rewards earned by the hlHYPE vault (after validator commissions) accrue to hlHYPE holders through exchange rate appreciation.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.STAKING_REWARDS]: "Daily HyperCore delegation rewards credited to HyperLink's hlHYPE staking relay, after validator commissions.",
  },
  SupplySideRevenue: {
    [LABEL_STAKING_REWARDS_TO_HOLDERS]: "All net HYPE staking rewards credited to the hlHYPE vault, passed to hlHYPE holders via exchange rate appreciation.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: false, // HyperCore distributes staking rewards once daily at 00:00 UTC
  fetch,
  chains: [CHAIN.HYPERLIQUID],
  start: "2026-06-08", // first daily delegation reward after initial 10,001 HYPE stake on 2026-06-07
  methodology,
  breakdownMethodology,
};

export default adapter;
