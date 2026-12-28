import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import ADDRESSES from '../../helpers/coreAssets.json'

// All three live markets are staked in native BNB and emit identical events.
// Addresses from https://docs.pancakeswap.finance/play/prediction/prediction-faq
//
// The fee Safe 0x21835332cBDf1b3530fAE9f6Cd66FEB9477dFC02 collects each market's fee with claimTreasury(). Until June 2026
// it swapped the BNB for CAKE and sent the CAKE to the burn Safe 0xcEba60280fb0ecd9A5A26A1552B90944770a4a0e. Since
// the vote to redirect side product fees to the treasury, it forwards the BNB to 0x5eBc62b5C6d92CF6E6d0f9166CB3aC60E9c4Ac84:
// https://snapshot.box/#/s:cakevote.eth/proposal/0x7a55c37b49aba6035e24a27dbabb95c83388f7338520e8b78cc07f66702c9451
// lastBuybackClaimBlock is the block of the last claim that was swapped for CAKE. Fees settled after it are
// collected by later claims, and the Safe forwards that BNB instead of swapping it.
const PREDICTION_MARKETS = [
  { address: "0x18B2A687610328590Bc8F2e5fEdDe3b582A49cdA", lastBuybackClaimBlock: 104300057 }, // BNBUSD, claim of 2026-06-15: 0xeff871bddb567cc61c673dfe8f6b69586cb1c72daf3c839c8f751743c3e37ae3
  { address: "0x48781a7d35f6137a9135Bbb984AF65fd6AB25618", lastBuybackClaimBlock: 101624404 }, // BTCUSD, live since 2025-09-08, claim of 2026-06-01: 0x4a8eecd3f86cee1a8713339e1c7fa7e65076e767c60a7c831062b2ad97938ed0
  { address: "0x7451F994A8D510CBCB46cF57D50F31F188Ff58F5", lastBuybackClaimBlock: 101624503 }, // ETHUSD, live since 2025-09-08, claim of 2026-06-01: 0xc746d7551fcfc72a4c02109f4d9771fdd06923f16271bd1fe896769b0e387d69
];
const MARKET_ADDRESSES = PREDICTION_MARKETS.map(market => market.address);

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
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();

  const bullLogs = await options.getLogs({
    targets: MARKET_ADDRESSES,
    eventAbi: EVENT_ABI.BET_BULL,
  });

  bullLogs.forEach(bet => {
    dailyVolume.add(ADDRESSES.bsc.WBNB, bet.amount);
  });

  const bearLogs = await options.getLogs({
    targets: MARKET_ADDRESSES,
    eventAbi: EVENT_ABI.BET_BEAR,
  });

  bearLogs.forEach(bet => {
    dailyVolume.add(ADDRESSES.bsc.WBNB, bet.amount);
  });

  // one array of logs per market, in the order of MARKET_ADDRESSES
  const rewardLogs: any[][] = await options.getLogs({
    targets: MARKET_ADDRESSES,
    eventAbi: EVENT_ABI.REWARDS_CALCULATED,
    onlyArgs: false,
    flatten: false,
  });

  // treasuryAmount is the settled fee, so rounds with no winners (whole pot to treasury) are covered too
  rewardLogs.forEach((logs, i) => {
    const { lastBuybackClaimBlock } = PREDICTION_MARKETS[i];
    logs.forEach((log: any) => {
      const fee = log.args.treasuryAmount;
      dailyFees.add(ADDRESSES.bsc.WBNB, fee, METRIC.PredictionFees);
      if (Number(log.blockNumber) > lastBuybackClaimBlock) {
        dailyRevenue.add(ADDRESSES.bsc.WBNB, fee, METRIC.PredictionRevenueToTreasury);
        dailyProtocolRevenue.add(ADDRESSES.bsc.WBNB, fee, METRIC.PredictionRevenueToTreasury);
      } else {
        dailyRevenue.add(ADDRESSES.bsc.WBNB, fee, METRIC.PredictionRevenueToHolders);
        dailyHoldersRevenue.add(ADDRESSES.bsc.WBNB, fee, METRIC.BuyBackAndBurn);
      }
    });
  });

  return {
    dailyVolume,
    // both sides stake into one pot, and the pot is what settlement pays out
    dailyNotionalVolume: dailyVolume.clone(),
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue,
    dailyHoldersRevenue,
  };
}

const methodology = {
  Volume: "Everything staked on the up and down sides of every five-minute round, across the BNB, BTC and ETH price markets.",
  NotionalVolume: "The size of each round's pot, which is what gets paid out when the round settles. Both sides stake into the same pot, so this matches the amount staked.",
  Fees: "3% of each round's total pot, counting both the winning and the losing stakes, taken when the round settles. When a round ends with nobody to pay out - the price finishes exactly where it started, or every bet was on the losing side — the whole pot goes to the treasury instead.",
  Revenue: "All of the fee is kept. Winners are paid out of the losing stakes, so there are no liquidity providers or market makers taking a share.",
  ProtocolRevenue: "Prediction fees that go to the PancakeSwap treasury: all of them since 15 June 2026 (1 June 2026 for the BTC and ETH markets), none before.",
  HoldersRevenue: "Prediction fees used to buy back and burn CAKE: all of them until 15 June 2026 (1 June 2026 for the BTC and ETH markets), none since.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.PredictionFees]: "3% of each round's total pot, taken when the round settles, or the whole pot when a round ends with no winners",
  },
  Revenue: {
    [METRIC.PredictionRevenueToHolders]: "Prediction fees used to buy back and burn CAKE: all of them until 15 June 2026 (1 June 2026 for the BTC and ETH markets), none since",
    [METRIC.PredictionRevenueToTreasury]: "Prediction fees that go to the PancakeSwap treasury: all of them since 15 June 2026 (1 June 2026 for the BTC and ETH markets), none before",
  },
  ProtocolRevenue: {
    [METRIC.PredictionRevenueToTreasury]: "Prediction fees that go to the PancakeSwap treasury: all of them since 15 June 2026 (1 June 2026 for the BTC and ETH markets), none before",
  },
  HoldersRevenue: {
    [METRIC.BuyBackAndBurn]: "Prediction fees used to buy back and burn CAKE: all of them until 15 June 2026 (1 June 2026 for the BTC and ETH markets), none since",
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
