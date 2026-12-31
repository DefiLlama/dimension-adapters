// https://docs.liquidcollective.io/v1/faqs#what-is-the-protocol-service-fee
import { Adapter, FetchOptions, FetchResultV2 } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";

const lsETH = "0x8c1BEd5b9a0928467c9B1341Da1D7BD5e10b6549";

const eventAbis = {
  rewardsEarned: 'event RewardsEarned(address indexed collector, uint256 oldTotalUnderlyingBalance, uint256 oldTotalSupply, uint256 newTotalUnderlyingBalance, uint256 newTotalSupply)',
  pulledELFees: 'event PulledELFees(uint256 amount)',
};

const fetch = async (options: FetchOptions): Promise<FetchResultV2> => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  // lsETH rate growth is not used: it also includes ETH returned from capped redemptions, which is not a new reward.
  const rewardReports = await options.getLogs({ target: lsETH, eventAbi: eventAbis.rewardsEarned });
  const executionLayerPulls = await options.getLogs({ target: lsETH, eventAbi: eventAbis.pulledELFees });

  let totalRewards = 0;
  let serviceFee = 0;
  for (const report of rewardReports) {
    const feeShares = Number(report.newTotalSupply - report.oldTotalSupply);
    totalRewards += Number(report.newTotalUnderlyingBalance - report.oldTotalUnderlyingBalance);
    serviceFee += feeShares * Number(report.newTotalUnderlyingBalance) / Number(report.newTotalSupply);
  }
  const serviceFeeRate = totalRewards > 0 ? serviceFee / totalRewards : 0;

  const executionLayerRewards = executionLayerPulls.reduce((sum, { amount }) => sum + Number(amount), 0);

  const addRewards = (rewards: number, label: string) => {
    dailyFees.addGasToken(rewards, label);
    dailyRevenue.addGasToken(rewards * serviceFeeRate, label);
    dailySupplySideRevenue.addGasToken(rewards * (1 - serviceFeeRate), label);
  };

  addRewards(totalRewards - executionLayerRewards, METRIC.STAKING_REWARDS);
  addRewards(executionLayerRewards, METRIC.MEV_REWARDS);

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  };
};

const adapter: Adapter = {
  version: 2,
  pullHourly: true,
  adapter: {
    [CHAIN.ETHEREUM]: {
      fetch,
      start: '2022-11-19',
    },
  },
  methodology: {
    Fees: "Total ETH staking rewards from all validators, including priority fees and MEV.",
    Revenue: "Liquid Collective's service fee on ETH staking rewards (15% through the 2024-03-31 report, 10% after).",
    ProtocolRevenue: "Liquid Collective's service fee on ETH staking rewards (15% through the 2024-03-31 report, 10% after).",
    SupplySideRevenue: "Staking rewards left to lsETH holders after the service fee (85% through the 2024-03-31 report, 90% after).",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.STAKING_REWARDS]: 'ETH rewards from running Beacon chain validators.',
      [METRIC.MEV_REWARDS]: 'Priority fees and MEV earned by the validators on the ETH execution layer.',
    },
    Revenue: {
      [METRIC.STAKING_REWARDS]: 'Share of ETH rewards from running Beacon chain validators to Liquid Collective.',
      [METRIC.MEV_REWARDS]: 'Share of execution layer priority fees and MEV to Liquid Collective.',
    },
    ProtocolRevenue: {
      [METRIC.STAKING_REWARDS]: 'Share of ETH rewards from running Beacon chain validators to Liquid Collective.',
      [METRIC.MEV_REWARDS]: 'Share of execution layer priority fees and MEV to Liquid Collective.',
    },
    SupplySideRevenue: {
      [METRIC.STAKING_REWARDS]: 'Share of ETH rewards from running Beacon chain validators to stakers.',
      [METRIC.MEV_REWARDS]: 'Share of execution layer priority fees and MEV to stakers.',
    },
  }
};

export default adapter;
