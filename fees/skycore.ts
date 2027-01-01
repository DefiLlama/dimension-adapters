import { FetchOptions, FetchResultV2, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";
import { METRIC } from "../helpers/metrics";

// Skycore (https://www.skycore.finance): Skyvault, a shared vault for Aero sAERO vote NFTs on Base.
// The vault votes the deposited NFTs, sells the pool fees and voting incentives they earn for USDC once a round
// (6.5 days), and settles each NFT's share. Depositors move from V3.2 to V3.3 over time, so both are counted.
const SKYVAULTS = [
  "0x1b8a86D3a877dD4e5f1Af3488aF9b53F66Ec4243", // SAeroVoteVault V3.2
  "0x3931611f84C8697c51d206F1bA65d3eB3798Ad53", // SAeroVoteVault V3.3
];

// Sell the rewards for the Skycore vaults and take a 0.15% routing fee from the output for the treasury
const REWARD_SWAPPERS = [
  "0x519B400B8049de822D0111ac0Fce1576744295a9", // used by V3.2
  "0x5f7b570adf742Ea5Ba0E1E526F47B8ca5123f3D8", // used by V3.3
];

// One per NFT and round. grossUsdc: the NFT's share of the round's sales in USDC; feeUsdc: the 15% performance fee
// (fixed at deploy); the rest goes to the depositor, in USDC and/or AERO
const POSITION_SETTLED_EVENT =
  "event PositionSettled(uint256 indexed tokenId, uint32 indexed roundId, uint256 grossUsdc, uint256 feeUsdc, uint256 paidUsdc, uint256 aero)";
// fee is in tokenOut. On a reward sale it is taken before the USDC reaches the vault, so grossUsdc does not include it.
// On the conversion of a round's USDC to AERO (payouts in AERO) it comes out of USDC that grossUsdc already counts
const SWAPPED_EVENT =
  "event Swapped(address indexed caller, address indexed tokenIn, address indexed tokenOut, uint256 amountIn, uint256 amountOut, uint256 fee, address router)";

const LABELS = {
  REWARDS_TO_DEPOSITORS: "Staking Rewards To Depositors",
};

const fetch = async (options: FetchOptions): Promise<FetchResultV2> => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const settlements = await options.getLogs({ targets: SKYVAULTS, eventAbi: POSITION_SETTLED_EVENT });
  for (const { grossUsdc, feeUsdc } of settlements) {
    dailyFees.add(ADDRESSES.base.USDC, grossUsdc, METRIC.STAKING_REWARDS);
    dailyRevenue.add(ADDRESSES.base.USDC, feeUsdc, METRIC.PERFORMANCE_FEES);
    dailySupplySideRevenue.add(ADDRESSES.base.USDC, grossUsdc - feeUsdc, LABELS.REWARDS_TO_DEPOSITORS);
  }

  const swaps = await options.getLogs({ targets: REWARD_SWAPPERS, eventAbi: SWAPPED_EVENT });
  for (const { tokenIn, tokenOut, fee } of swaps) {
    dailyRevenue.add(tokenOut, fee, METRIC.SWAP_FEES);
    if (tokenIn.toLowerCase() === ADDRESSES.base.USDC.toLowerCase())
      dailySupplySideRevenue.add(tokenOut, -fee, LABELS.REWARDS_TO_DEPOSITORS); // already in grossUsdc, paid by the depositors' share
    else dailyFees.add(tokenOut, fee, METRIC.SWAP_FEES);
  }

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  };
};

const REVENUE_BREAKDOWN = {
  [METRIC.PERFORMANCE_FEES]: "15% of each NFT's share of the round, paid to the Skycore treasury in USDC.",
  [METRIC.SWAP_FEES]: "0.15% routing fee on the reward sales and on the conversion to AERO, paid to the Skycore treasury.",
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  allowNegativeValue: true, // the USDC to AERO conversion fee (a few cents) can fall in an earlier hour than the settlement it belongs to
  doublecounted: true, // the pool fees and incentives are also counted on Aero, which pays them to its voters
  chains: [CHAIN.BASE],
  start: "2026-12-10", // Skyvault V3.2 deployment; the first round settled on 2026-12-17
  fetch,
  methodology: {
    Fees: "Rewards earned by the sAERO vote NFTs in Skyvault (pool fees and voting incentives), valued at the USDC they were sold for and counted when a round settles, about once a week, plus the routing fee on those sales.",
    Revenue: "15% performance fee on the settled rewards plus the 0.15% routing fee on reward sales and on the conversion to AERO for payouts in AERO.",
    ProtocolRevenue: "All revenue goes to the Skycore treasury.",
    SupplySideRevenue: "The settled rewards after the 15% fee and the routing fee on the conversion to AERO, paid to the depositors in USDC or AERO.",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.STAKING_REWARDS]: "Pool fees and voting incentives earned by the deposited sAERO, sold for USDC.",
      [METRIC.SWAP_FEES]: "0.15% routing fee on the reward sales.",
    },
    Revenue: REVENUE_BREAKDOWN,
    ProtocolRevenue: REVENUE_BREAKDOWN,
    SupplySideRevenue: {
      [LABELS.REWARDS_TO_DEPOSITORS]: "The rewards left after the 15% performance fee and the routing fee on the conversion to AERO, paid to the depositors in USDC or AERO.",
    },
  },
};

export default adapter;
