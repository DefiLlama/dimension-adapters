/**
 * Berachain Bribes Revenue Methodology
 * 
 * This adapter tracks incentive tokens distributed through Berachain's Proof-of-Liquidity (PoL) system
 * as "bribes" paid to validators and delegators. In Berachain's PoL mechanism, protocols can add 
 * incentive tokens to whitelisted reward vaults to encourage BGT (Berachain Governance Token) delegation
 * to specific validators. These incentives are distributed proportionally based on BGT emissions.
 * 
 * We count as bribes:
 * 1. BGTBoosterIncentivesProcessed events - incentives distributed through the BGT booster mechanism
 * 2. IncentivesProcessed events - direct incentive distributions from reward vaults
 * 
 * The methodology captures the total value of incentive tokens flowing through the ecosystem,
 * representing the "bribes" that protocols pay to attract validator delegation and liquidity.
 * This creates a market-driven mechanism where protocols compete for block space and validator attention
 * through incentive offerings.
 * 
 * Source: https://docs.berachain.com/learn/guides/add-incentives-for-reward-vault
 */

import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { getPairLogs } from "../../helpers/uniswap";
import ADDRESSES from "../../helpers/coreAssets.json";
import { ethers } from "ethers";

// Contracts: https://docs.berachain.com/build/getting-started/deployed-contracts
const REWARD_VAULT_FACTORY = "0x94Ad6Ac84f6C6FbA8b8CCbD71d9f4f101def52a8";
const REWARD_VAULT_FACTORY_FROM_BLOCK = 286945; // first vault
const INCENTIVES_COLLECTOR = "0x1984baf659607cc5f206c55bb3b00eb3e180190b";
const SWBERA_VAULT = "0x118d2ceee9785eaf70c15cd74cd84c9f8c3eec9a";
const WBERA = ADDRESSES.berachain.WBERA;

const fetch: any = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();

  const vaults = await options.getLogs({
    target: REWARD_VAULT_FACTORY,
    eventAbi: "event VaultCreated(address indexed stakingToken, address indexed vault)",
    fromBlock: REWARD_VAULT_FACTORY_FROM_BLOCK,
    cacheInCloud: true,
  });
  // one topic scan per event is several times faster than a query over the 900+ vaults
  const getVaultLogs = async (eventAbi: string) => (await getPairLogs({ getLogs: options.getLogs, pairIds: vaults.map((log) => log.vault), eventAbi, scanLogsByTopic: true })).flat();

  const toHolders = await getVaultLogs("event BGTBoosterIncentivesProcessed(bytes indexed pubkey, address indexed token, uint256 bgtEmitted, uint256 amount)");
  toHolders.forEach(({ token, amount }) => {
    dailyFees.add(token, amount, "Bribes");
    dailyHoldersRevenue.add(token, amount, "Bribes to holders");
  });

  const toValidators = await getVaultLogs("event IncentivesProcessed(bytes indexed pubkey, address indexed token, uint256 bgtEmitted, uint256 amount)");
  toValidators.forEach(({ token, amount }) => {
    dailyFees.add(token, amount, "Bribes");
    dailySupplySideRevenue.add(token, amount, "Bribes to validators");
  });

  const toProtocol = await getVaultLogs("event IncentiveFeeCollected(address indexed token, uint256 amount)");
  toProtocol.forEach(({ token, amount }) => {
    dailyFees.add(token, amount, "Bribes");
    dailyProtocolRevenue.add(token, amount, "Bribes to protocol");
  });

  // PoL Next (block 23207664, 2026-07-07): vaults send everything after the validator commission to the IncentivesCollector
  // (IncentivesCollected), which auctions it for WBERA paid to sWBERA and LST stakers. https://docs.berachain.com/general/proof-of-liquidity/changelog
  // Sample tx 0x37dfa08fe05b427781263460d1060f8d537379a23434429b740f360b95256909
  const toStakers = await getVaultLogs("event IncentivesCollected(bytes indexed pubkey, address indexed token, uint256 rewardsEmitted, uint256 amount)");
  if (toStakers.length) {
    // The collector (BGTIncentiveFeeCollector) splits each WBERA payout between the sWBERA vault and the registered LST
    // staker vaults by stake (_splitAmount); RewardConverted logs each LST vault's WBERA. LST stakers are suppliers.
    const swberaTransfers = await options.getLogs({
      target: WBERA,
      eventAbi: "event Transfer(address indexed from, address indexed to, uint256 value)",
      topics: [ethers.id("Transfer(address,address,uint256)"), ethers.zeroPadValue(INCENTIVES_COLLECTOR, 32), ethers.zeroPadValue(SWBERA_VAULT, 32)],
    });
    const lstPayouts = await options.getLogs({
      target: INCENTIVES_COLLECTOR,
      eventAbi: "event RewardConverted(address indexed vault, uint256 wberaAmount, uint256 lstAmount)",
    });
    const swberaWbera = swberaTransfers.reduce((sum, log) => sum + Number(log.value), 0);
    const lstWbera = lstPayouts.reduce((sum, log) => sum + Number(log.wberaAmount), 0);
    // no collector payout that day means the sWBERA / LST split is unknown
    if (!(swberaWbera + lstWbera)) throw new Error("berachain-bribes: no IncentivesCollector payout to split IncentivesCollected");
    const lstShare = lstWbera / (swberaWbera + lstWbera);

    toStakers.forEach(({ token, amount }) => {
      const toLstStakers = Number(amount) * lstShare;
      dailyFees.add(token, amount, "Bribes");
      dailyHoldersRevenue.add(token, Number(amount) - toLstStakers, "Bribes to sWBERA stakers");
      dailySupplySideRevenue.add(token, toLstStakers, "Bribes to LST stakers");
    });
  }

  const dailyRevenue = dailyHoldersRevenue.clone();
  dailyRevenue.add(dailyProtocolRevenue);

  return {
    dailyFees,
    dailyRevenue,
    dailyHoldersRevenue,
    dailySupplySideRevenue,
    dailyProtocolRevenue,
  };
};

const methodology = {
  Fees: "Bribes are distributed to holders, validators, and the protocol.",
  Revenue: "Bribes not paid to validators: BGT booster incentives distributed to BGT holders and incentive fee taxes collected by the protocol until PoL Next (2026-07-07), and the sWBERA stakers' share of incentives collected since.",
  HoldersRevenue: "BGT booster incentives distributed to BGT holders via Berachain Reward Vaults until PoL Next (2026-07-07), and the sWBERA stakers' share of incentives collected since.",
  SupplySideRevenue: "Incentive tokens distributed to validators via IncentivesProcessed events, and since PoL Next (2026-07-07) the LST stakers' share of incentives collected.",
  ProtocolRevenue: "Incentive fee taxes collected by the protocol via IncentiveFeeCollected events.",
};

const breakdownMethodology = {
  Fees: {
    "Bribes": "Incentive tokens paid out by Berachain Reward Vaults when validators distribute rewards: the validator commission, the BGT booster share and the incentive fee until PoL Next (2026-07-07), the validator commission and the IncentivesCollector share since.",
  },
  Revenue: {
    "Bribes to holders": "BGT booster incentives distributed to BGT holders (BGTBoosterIncentivesProcessed), until PoL Next on 2026-07-07.",
    "Bribes to protocol": "Incentive fee taxes collected via IncentiveFeeCollected, until PoL Next on 2026-07-07.",
    "Bribes to sWBERA stakers": "Incentives net of validator commission sent to the IncentivesCollector (IncentivesCollected), auctioned for WBERA; the sWBERA vault's share of each payout, since PoL Next on 2026-07-07.",
  },
  HoldersRevenue: {
    "Bribes to holders": "BGT booster incentives distributed to BGT holders (BGTBoosterIncentivesProcessed), until PoL Next on 2026-07-07.",
    "Bribes to sWBERA stakers": "Incentives net of validator commission sent to the IncentivesCollector (IncentivesCollected), auctioned for WBERA; the sWBERA vault's share of each payout, since PoL Next on 2026-07-07.",
  },
  SupplySideRevenue: {
    "Bribes to validators": "Validator commission on incentives, paid to the validator operator (IncentivesProcessed).",
    "Bribes to LST stakers": "Incentives sent to the IncentivesCollector (IncentivesCollected): the registered LST staker vaults' share of each WBERA payout, split by stake, since PoL Next on 2026-07-07.",
  },
  ProtocolRevenue: {
    "Bribes to protocol": "Incentive fee taxes collected via IncentiveFeeCollected, until PoL Next on 2026-07-07.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: false, // the sWBERA and LST split needs a full day of collector payouts
  fetch,
  chains: [CHAIN.BERACHAIN],
  start: "2025-02-05",
  methodology,
  breakdownMethodology,
};

export default adapter;
