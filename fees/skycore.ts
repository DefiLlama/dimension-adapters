import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";
import { METRIC } from "../helpers/metrics";

const USDC = ADDRESSES.base.USDC;

const SKYVAULTS = [
  "0x1b8a86D3a877dD4e5f1Af3488aF9b53F66Ec4243", // SAeroVoteVault V3.2
  "0x3931611f84C8697c51d206F1bA65d3eB3798Ad53", // SAeroVoteVault V3.3
];

// The vaults also sell through RewardSwapper contracts, which charge no fee
const AGGREGATOR_SWAPPERS = [
  "0x519B400B8049de822D0111ac0Fce1576744295a9", // used by V3.2
  "0x5f7b570adf742Ea5Ba0E1E526F47B8ca5123f3D8", // used by V3.3
];

const POSITION_SETTLED_EVENT =
  "event PositionSettled(uint256 indexed tokenId, uint32 indexed roundId, uint256 grossUsdc, uint256 feeUsdc, uint256 paidUsdc, uint256 aero)";
const SWAPPED_EVENT =
  "event Swapped(address indexed caller, address indexed tokenIn, address indexed tokenOut, uint256 amountIn, uint256 amountOut, uint256 fee, address router)";

const LABELS = {
  VOTING_REWARDS: "Voting Rewards",
  VOTING_REWARDS_TO_DEPOSITORS: "Voting Rewards To Depositors",
  PERFORMANCE_FEES_TO_TREASURY: "Performance Fees To Treasury",
  SWAP_FEES_TO_TREASURY: "Token Swap Fees To Treasury",
};

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const settlements = await options.getLogs({ targets: SKYVAULTS, eventAbi: POSITION_SETTLED_EVENT });
  for (const { grossUsdc, feeUsdc } of settlements) {
    dailyFees.add(USDC, grossUsdc, LABELS.VOTING_REWARDS);
    dailyRevenue.add(USDC, feeUsdc, LABELS.PERFORMANCE_FEES_TO_TREASURY);
    dailySupplySideRevenue.add(USDC, grossUsdc - feeUsdc, LABELS.VOTING_REWARDS_TO_DEPOSITORS);
  }

  const swaps = await options.getLogs({ targets: AGGREGATOR_SWAPPERS, eventAbi: SWAPPED_EVENT });
  for (const { tokenIn, tokenOut, fee } of swaps) {
    dailyRevenue.add(tokenOut, fee, LABELS.SWAP_FEES_TO_TREASURY);

    // grossUsdc is net of the fee on reward sales, but still includes the fee on USDC to AERO payout conversions
    const isPayoutConversion = tokenIn.toLowerCase() === USDC.toLowerCase();
    if (isPayoutConversion) dailySupplySideRevenue.subtractToken(tokenOut, fee, LABELS.VOTING_REWARDS_TO_DEPOSITORS);
    else dailyFees.add(tokenOut, fee, METRIC.SWAP_FEES);
  }

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  allowNegativeValue: true, // the AERO conversion fee can fall in an earlier hour than the settlement it belongs to
  doublecounted: true, // the same pool fees and voting incentives are counted on Aero
  chains: [CHAIN.BASE],
  start: "2026-12-10",
  fetch,
  methodology: {
    Fees: "Pool fees and voting incentives earned by the sAERO vote NFTs deposited in Skyvault (counted when a voting round settles, about once a week), plus the 0.15% routing fee on rewards sold through Skycore's aggregator swapper, excluding rewards from votes made before an NFT was deposited.",
    Revenue: "15% performance fee on the settled voting rewards, plus the 0.15% routing fee on reward sales and AERO payout conversions made through Skycore's aggregator swapper.",
    ProtocolRevenue: "The 15% performance fee on settled voting rewards and the 0.15% aggregator routing fee, both collected by the Skycore treasury.",
    SupplySideRevenue: "Voting rewards paid to the depositors in USDC or AERO, after the 15% performance fee and the routing fee on AERO payout conversions.",
  },
  breakdownMethodology: {
    Fees: {
      [LABELS.VOTING_REWARDS]: "Pool fees and voting incentives earned by the deposited sAERO vote NFTs, valued at the USDC they were sold for.",
      [METRIC.SWAP_FEES]: "0.15% routing fee on rewards sold through Skycore's aggregator swapper. Sales through its other swapper carry no fee.",
    },
    Revenue: {
      [LABELS.PERFORMANCE_FEES_TO_TREASURY]: "15% of the settled voting rewards, kept by Skycore.",
      [LABELS.SWAP_FEES_TO_TREASURY]: "0.15% routing fee on reward sales and AERO payout conversions made through Skycore's aggregator swapper, kept by Skycore.",
    },
    ProtocolRevenue: {
      [LABELS.PERFORMANCE_FEES_TO_TREASURY]: "15% of the settled voting rewards, collected in USDC by the Skycore treasury.",
      [LABELS.SWAP_FEES_TO_TREASURY]: "0.15% routing fee on reward sales and AERO payout conversions, sent by the aggregator swapper to the Skycore treasury.",
    },
    SupplySideRevenue: {
      [LABELS.VOTING_REWARDS_TO_DEPOSITORS]: "The 85% of settled voting rewards left for the depositors, minus the routing fee on AERO payout conversions.",
    },
  },
};

export default adapter;
