import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import ADDRESSES from '../../helpers/coreAssets.json'

// All three live markets are staked in native BNB and emit identical events.
// Addresses from https://docs.pancakeswap.finance/play/prediction/prediction-faq
const PREDICTION_MARKETS = [
  "0x18B2A687610328590Bc8F2e5fEdDe3b582A49cdA", // BNBUSD
  "0x48781a7d35f6137a9135Bbb984AF65fd6AB25618", // BTCUSD, live since 2025-09-08
  "0x7451F994A8D510CBCB46cF57D50F31F188Ff58F5", // ETHUSD, live since 2025-09-08
];

// Side product fees go to the treasury instead of the CAKE burn: https://snapshot.box/#/s:cakevote.eth/proposal/0x7a55c37b49aba6035e24a27dbabb95c83388f7338520e8b78cc07f66702c9451
// The vote closed on 21 June, but fees settled from 15 June were claimed after it.
const FEES_TO_TREASURY_DATE = '2026-06-15';

const EVENT_ABI = {
  REWARDS_CALCULATED: "event RewardsCalculated (uint256 indexed epoch, uint256 rewardBaseCalAmount, uint256 rewardAmount, uint256 treasuryAmount)",
  BET_BEAR: "event BetBear (address indexed sender,uint256 indexed epoch, uint256 amount)",
  BET_BULL: "event BetBull (address indexed sender,uint256 indexed epoch, uint256 amount)"
};

const METRIC = {
  PredictionFees: 'Prediction Fees',
  PredictionRevenueToHolders: 'Prediction Fees To Holders',
  PredictionRevenueToTreasury: 'Prediction Fees To Treasury',
  BuyBackAndBurn: 'Buy Back And Burn CAKE',
}

async function fetch(options: FetchOptions) {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();

  const bullLogs = await options.getLogs({
    targets: PREDICTION_MARKETS,
    eventAbi: EVENT_ABI.BET_BULL,
  });

  bullLogs.forEach(bet => {
    dailyVolume.add(ADDRESSES.bsc.WBNB, bet.amount);
  });

  const bearLogs = await options.getLogs({
    targets: PREDICTION_MARKETS,
    eventAbi: EVENT_ABI.BET_BEAR,
  });

  bearLogs.forEach(bet => {
    dailyVolume.add(ADDRESSES.bsc.WBNB, bet.amount);
  });

  const rewardLogs = await options.getLogs({
    targets: PREDICTION_MARKETS,
    eventAbi: EVENT_ABI.REWARDS_CALCULATED,
  });

  // treasuryAmount is the settled fee, so rounds with no winners (whole pot to treasury) are covered too
  rewardLogs.forEach(reward => {
    dailyFees.add(ADDRESSES.bsc.WBNB, reward.treasuryAmount);
  });

  const feesGoToTreasury = options.dateString >= FEES_TO_TREASURY_DATE;

  return {
    dailyVolume,
    // both sides stake into one pot, and the pot is what settlement pays out
    dailyNotionalVolume: dailyVolume.clone(),
    dailyFees: dailyFees.clone(1, METRIC.PredictionFees),
    dailyRevenue: dailyFees.clone(1, feesGoToTreasury ? METRIC.PredictionRevenueToTreasury : METRIC.PredictionRevenueToHolders),
    dailyProtocolRevenue: feesGoToTreasury ? dailyFees.clone(1, METRIC.PredictionRevenueToTreasury) : 0,
    dailyHoldersRevenue: feesGoToTreasury ? 0 : dailyFees.clone(1, METRIC.BuyBackAndBurn),
  };
}

const methodology = {
  Volume: "Everything staked on the up and down sides of every five-minute round, across the BNB, BTC and ETH price markets.",
  NotionalVolume: "The size of each round's pot, which is what gets paid out when the round settles. Both sides stake into the same pot, so this matches the amount staked.",
  Fees: "3% of each round's total pot, counting both the winning and the losing stakes, taken when the round settles. When a round ends with nobody to pay out - the price finishes exactly where it started, or every bet was on the losing side — the whole pot goes to the treasury instead.",
  Revenue: "All of the fee is kept. Winners are paid out of the losing stakes, so there are no liquidity providers or market makers taking a share.",
  ProtocolRevenue: "All prediction fees go to the PancakeSwap treasury since 15 June 2026, none before.",
  HoldersRevenue: "All prediction fees were used to buy back and burn CAKE before 15 June 2026, none since.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.PredictionFees]: "3% of each round's total pot, taken when the round settles, or the whole pot when a round ends with no winners",
  },
  Revenue: {
    [METRIC.PredictionRevenueToHolders]: "Prediction fees used to buy back and burn CAKE, before 15 June 2026",
    [METRIC.PredictionRevenueToTreasury]: "Prediction fees kept by the PancakeSwap treasury, since 15 June 2026",
  },
  ProtocolRevenue: {
    [METRIC.PredictionRevenueToTreasury]: "Prediction fees kept by the PancakeSwap treasury, since 15 June 2026",
  },
  HoldersRevenue: {
    [METRIC.BuyBackAndBurn]: "Prediction fees used to buy back and burn CAKE, before 15 June 2026",
  },
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.BSC],
  start: "2021-08-26",
  methodology,
  breakdownMethodology,
};

export default adapter;
