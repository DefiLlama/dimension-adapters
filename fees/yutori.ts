import asyncRetry from "async-retry";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";

// Books that charge the open fee: 0.05% of the option's size, in USDC (BookOps.sol, FEE_BPS = 5).
// Source: https://github.com/Yutoritrade/yutori-engine. The first books (before v3) charged nothing.
const BOOKS = [
  "0x2904f4a77bbb730232c86e3cd297fb9129581c4d", // v3
  "0xd496f1b14364eb1e18647ea32d553a9a7d546f7a", // v4
  "0xe0da4c2ef54f29c443c70358707c8eb1ebe527ae", // v5, current
  "0x0de4fe168eb730da6c8eeea1c8f0a748471cc179", // spreads, straddles and strangles
];

const YTR = "0x5ebd8efb0ff0387702365ec0baccda20621f54eb";
// Holds what traders prepay in YTR. Replaced 0x18bff1c4fecb4f8d5e853e4a65bf37643a7a3754 on 2026-12-01, before YTR had a price
const FUEL = "0xbdfb54090704abe7c7649fbca3bd99e4dea22d12";
// Buys YTR with the HYPE sent to it and burns it in the same call (YutoriBuyBurn.sol)
const BUY_BURN = "0x2312541ba99dd84a15ec12de229eb93ecb416fbb";
// YTR staking vault. Its HYPE rewards are the part of YTR's creator fees that the team pays in, streamed over 7 days
const VAULT = "0xad81960c747ba6b0e5fd604bb16439547e382bcf";

const OPEN_FEES = "Option Open Fees";
const FUEL_FEES = "Fuel Fees";
const HARD_FLOOR = "Hard Floor Premiums";
const FUEL_BURNED = "Fuel Fees Burned";
const HARD_FLOOR_TO_STAKERS = "Hard Floor Premiums To Stakers";
const CREATOR_FEES_TO_STAKERS = "Creator Fees To Stakers";

const fetchHyperliquid = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const logs = await options.getLogs({ targets: BOOKS, eventAbi: "event FeePaid(address indexed account, uint256 fee)" });
  logs.forEach((log: any) => dailyFees.addUSDValue(Number(log.fee) / 1e6, OPEN_FEES)); // USDC, 6 decimals
  return { dailyFees, dailyUserFees: dailyFees.clone(), dailyRevenue: dailyFees.clone(), dailyProtocolRevenue: 0, dailyHoldersRevenue: 0 };
};

// Elysium's public RPC answers 429 to bursts: pace and retry each read. A log can come back twice when a range is split.
const elysiumLogs = async (options: FetchOptions, target: string, eventAbi: string) => {
  const logs = await asyncRetry(async () => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    return options.getLogs({ target, eventAbi, onlyArgs: false });
  }, { retries: 3, minTimeout: 3000, factor: 1.5 });
  return [...new Map(logs.map((log: any) => [`${log.transactionHash}-${log.logIndex}`, log.args])).values()];
};

const fetchElysium = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();

  const burned = await elysiumLogs(options, FUEL, "event Burned(address indexed user, uint256 amount, bytes32 indexed ref)");
  const premiums = await elysiumLogs(options, FUEL, "event PremiumPaid(address indexed user, uint256 amount, bytes32 indexed ref)");
  const buybacks = await elysiumLogs(options, BUY_BURN, "event Burned(uint256 indexed round, address indexed from, uint256 hypeIn, uint256 burned, uint256 usdcSpent, bytes32 ref)");
  const rewards = await elysiumLogs(options, VAULT, "event RewardsAdded(address indexed from, uint256 amount)");

  burned.forEach((log: any) => {
    dailyFees.add(YTR, log.amount, FUEL_FEES);
    dailyRevenue.add(YTR, log.amount, FUEL_FEES);
    dailyHoldersRevenue.add(YTR, log.amount, FUEL_BURNED);
  });
  premiums.forEach((log: any) => {
    dailyFees.add(YTR, log.amount, HARD_FLOOR);
    dailySupplySideRevenue.add(YTR, log.amount, HARD_FLOOR_TO_STAKERS); // the stakers' pool pays the covers
  });
  // paid for with the open fees of earlier days, which are counted as fees and revenue on Hyperliquid
  buybacks.forEach((log: any) => dailyHoldersRevenue.addGasToken(log.hypeIn, METRIC.TOKEN_BUY_BACK));
  // trading fees of the YTR token itself, not paid by option traders: only the part that reaches stakers is counted
  rewards.forEach((log: any) => dailyHoldersRevenue.addGasToken(log.amount, CREATOR_FEES_TO_STAKERS));

  return { dailyFees, dailyUserFees: dailyFees.clone(), dailyRevenue, dailySupplySideRevenue, dailyProtocolRevenue: 0, dailyHoldersRevenue };
};

const methodology = {
  Fees: "What traders pay yutori: 0.05% of an option's size in USDC when it opens, fuel (0.02% of the position's size per day, in YTR) and the optional Hard Floor premium (2% of the budget, in YTR). Hyperliquid's own trading fees and funding, and the trading fees of the YTR token, are not included.",
  UserFees: "Same as Fees: all of them are paid by traders.",
  Revenue: "Open fees and fuel. Up to half of an open fee can go to the trader's inviter, in HYPE from a referral pool. The pool has paid nothing so far, so the whole fee is counted here.",
  SupplySideRevenue: "Hard Floor premiums, paid to the YTR stakers whose pool covers losses past an option's budget.",
  ProtocolRevenue: "None: fuel is burned, and the open fees are used to buy back and burn YTR.",
  HoldersRevenue: "Fuel burned, and YTR bought back with the open fees and burned. A buyback is counted on the day it happens, on Elysium, not on the day its fees were paid. Also the HYPE streamed to YTR stakers: the part of the YTR token's creator fees that the team pays in.",
};

const REVENUE = {
  [OPEN_FEES]: "0.05% of the option's size in USDC, taken by the book when the option opens.",
  [FUEL_FEES]: "YTR taken from the traders' prepaid fuel while their options run.",
};
const FEES = {
  ...REVENUE,
  [HARD_FLOOR]: "YTR paid for the optional cover against a loss past the budget.",
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  adapter: {
    [CHAIN.HYPERLIQUID]: { fetch: fetchHyperliquid, start: "2026-12-01" }, // first option that paid the fee
    [CHAIN.ELYSIUM]: { fetch: fetchElysium, start: "2026-12-02" }, // first day YTR has a price
  },
  methodology,
  breakdownMethodology: {
    Fees: FEES,
    UserFees: FEES,
    Revenue: REVENUE,
    SupplySideRevenue: {
      [HARD_FLOOR_TO_STAKERS]: "YTR paid for the cover and added to the staking pool.",
    },
    HoldersRevenue: {
      [FUEL_BURNED]: "YTR taken as fuel and burned.",
      [METRIC.TOKEN_BUY_BACK]: "HYPE spent buying YTR that is burned in the same transaction.",
      [CREATOR_FEES_TO_STAKERS]: "HYPE from the YTR token's creator fees added to the staking vault. Only the part paid in for stakers, not all creator fees.",
    },
  },
};

export default adapter;
