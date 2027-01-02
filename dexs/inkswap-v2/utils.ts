import { Balances } from "@defillama/sdk";
import { FetchOptions } from "../../adapters/types";
import { METRIC } from "../../helpers/metrics";
import { addOneToken } from "../../helpers/prices";

// InkSwap on Ink, shared by dexs/inkswap-v2 and dexs/inkswap-v3. Contracts: https://inkswap.org/docs/contracts
const VOTER = "0x75f32B74E64bA575C3b02EE9F95cceaA9d21dbf1";
const VOTER_BLOCK = 65310394;

const gaugeCreatedEvent = "event GaugeCreated(address indexed poolFactory, address indexed votingRewardsFactory, address indexed gaugeFactory, address pool, address bribeVotingReward, address feeVotingReward, address gauge, address creator)";
const notifyRewardEvent = "event NotifyReward(address indexed from, address indexed reward, uint256 indexed epoch, uint256 amount)";

const LABELS = {
  VOTERS: "Swap Fees To Voters",
  LPS: "Swap Fees To LPs",
  BRIBES_PAID: "External Bribes Rewards",
  BRIBES: "External Bribes Revenue",
};

export type Gauge = { pool: string; gauge: string; bribes: string };

// The voter serves the V2 and the V3 pools: only the gauges of one pool factory are returned, at most one per pool
export const getGauges = async (options: FetchOptions, poolFactory: string): Promise<Gauge[]> => {
  const logs = await options.getLogs({ target: VOTER, fromBlock: VOTER_BLOCK, eventAbi: gaugeCreatedEvent, cacheInCloud: true });
  return logs
    .filter((log) => log.poolFactory.toLowerCase() === poolFactory.toLowerCase())
    .map((log) => ({ pool: log.pool.toLowerCase(), gauge: log.gauge.toLowerCase(), bribes: log.bribeVotingReward }));
};

// Tokens that third parties deposit for the voters of a pool
export const getBribes = async (options: FetchOptions, gauges: Gauge[]) => {
  const dailyBribes = options.createBalances();
  if (!gauges.length) return dailyBribes;
  const logs = await options.getLogs({ targets: gauges.map(({ bribes }) => bribes), eventAbi: notifyRewardEvent });
  logs.forEach((log) => dailyBribes.add(log.reward, log.amount));
  return dailyBribes;
};

// Part of the fees of a pool that went to its voters. Roundings can go slightly past the bounds
export const getShare = (forVoters: number, paid: number) => paid > 0 ? Math.min(Math.max(forVoters / paid, 0), 1) : 0;

export type Swap = {
  token0: string;
  token1: string;
  amount0: number;
  amount1: number;
  feeRate: number; // part of the swap taken as a fee
  votersShare: number; // part of that fee that goes to the voters, the rest stays with the liquidity providers
};

export const addUp = ({ chain, createBalances }: FetchOptions, swaps: Swap[], dailyBribes: Balances) => {
  const dailyVolume = createBalances();
  const dailyFees = createBalances();
  const dailyUserFees = createBalances();
  const dailyRevenue = createBalances();
  const dailySupplySideRevenue = createBalances();

  swaps.forEach(({ feeRate, votersShare, ...sides }) => {
    // The fee is valued on the side of the swap that gives the volume, so a token without a price does not hide it
    const { token, amount } = addOneToken({ chain, balances: dailyVolume, ...sides });
    const fee = amount * feeRate;
    dailyFees.add(token, fee, METRIC.SWAP_FEES);
    dailyUserFees.add(token, fee, METRIC.SWAP_FEES);
    dailyRevenue.add(token, fee * votersShare, LABELS.VOTERS);
    dailySupplySideRevenue.add(token, fee * (1 - votersShare), LABELS.LPS);
  });
  // Bribes are not paid by traders, so they stay out of UserFees
  dailyFees.add(dailyBribes, LABELS.BRIBES_PAID);
  dailyRevenue.add(dailyBribes, LABELS.BRIBES);

  return { dailyVolume, dailyFees, dailyUserFees, dailyRevenue, dailyHoldersRevenue: dailyRevenue, dailySupplySideRevenue };
};

const swapFees = { [METRIC.SWAP_FEES]: "Fees paid by traders on each swap." };
const voters = {
  [LABELS.VOTERS]: "Swap fees that go to the INKS lockers who vote for the pool.",
  [LABELS.BRIBES]: "Tokens deposited by third parties for the INKS lockers who vote for a pool.",
};
export const breakdownMethodology = {
  Fees: { ...swapFees, [LABELS.BRIBES_PAID]: "Tokens deposited by third parties for the INKS lockers who vote for a pool." },
  UserFees: swapFees,
  Revenue: voters,
  HoldersRevenue: voters,
  SupplySideRevenue: { [LABELS.LPS]: "Swap fees kept by liquidity providers who do not stake." },
};
