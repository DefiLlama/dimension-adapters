import { id } from "ethers";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { dedupeLogs } from "../helpers/elyspump";
import { METRIC } from "../helpers/metrics";

// yutori's token YTR trades on Montra. yutori's option fees are in fees/yutori.ts
const MONTRA_HOOK = "0x6b1216a40b65c83e9c9e18a562c446697b8cf8ec";
const YTR_POOL_ID = "0xee608adaff92fff7334dcdabbcfbd0218f617b6a84046f7f48ca6ce2fce385d5"; // paired with native HYPE
const STAKING_VAULT = "0xad81960c747ba6b0e5fd604bb16439547e382bcf"; // https://github.com/Yutoritrade/yutori-engine, YutoriVault.sol

const FEE_ACCRUED = "event FeeAccrued(bytes32 indexed poolId, bool zeroForOne, int256 amountSpecified, uint256 fee, uint256 protocolPart)";
const SEED_FEES_HARVESTED = "event SeedFeesHarvested(bytes32 indexed poolId, address indexed caller, uint256 quoteToCreator, uint256 tokensBurned)";
const REWARDS_ADDED = "event RewardsAdded(address indexed from, uint256 amount)";

const SEED_LP_FEES = "Seed LP Fees";
const FEES_TO_TEAM = "Creator Fees To Team";
const FEES_TO_STAKERS = "Creator Fees To Stakers";

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();

  const getYtrPoolLogs = async (eventAbi: string, signature: string) =>
    dedupeLogs(await options.getLogs({ target: MONTRA_HOOK, eventAbi, topics: [id(signature), YTR_POOL_ID], onlyArgs: false }));

  const swapFees = await getYtrPoolLogs(FEE_ACCRUED, "FeeAccrued(bytes32,bool,int256,uint256,uint256)");
  const seedFees = await getYtrPoolLogs(SEED_FEES_HARVESTED, "SeedFeesHarvested(bytes32,address,uint256,uint256)");
  const rewards = dedupeLogs(await options.getLogs({ target: STAKING_VAULT, eventAbi: REWARDS_ADDED, onlyArgs: false }));

  swapFees.forEach(({ args }) => dailyFees.addGasToken(BigInt(args.fee) - BigInt(args.protocolPart), METRIC.CREATOR_FEES));
  seedFees.forEach(({ args }) => dailyFees.addGasToken(args.quoteToCreator, SEED_LP_FEES));
  rewards.forEach(({ args }) => dailyHoldersRevenue.addGasToken(args.amount, FEES_TO_STAKERS));

  const dailyProtocolRevenue = options.createBalances();
  dailyProtocolRevenue.add(dailyFees, FEES_TO_TEAM);
  dailyProtocolRevenue.subtract(dailyHoldersRevenue, FEES_TO_TEAM);

  return { dailyFees, dailyUserFees: dailyFees.clone(), dailyRevenue: dailyFees.clone(), dailyProtocolRevenue, dailyHoldersRevenue };
};

const methodology = {
  Fees: "Creator fees yutori earns on its token YTR: the creator's part of the fee Montra charges on every YTR trade, plus the creator's part of the LP fees earned by the pool's seed liquidity. The seed liquidity also earns LP fees in YTR, which Montra's hook burns; these are not counted. Montra's own part and yutori's option fees are not included.",
  UserFees: "Same as Fees: all of them are paid by YTR traders.",
  Revenue: "All creator fees go to yutori.",
  ProtocolRevenue: "Creator fees kept by the yutori team: all of them minus what is streamed to YTR stakers.",
  HoldersRevenue: "HYPE streamed to YTR stakers. yutori pays part of its creator fees into a reserve that streams to the staking vault over 7 days, so rewards are counted later than the fees that fund them.",
};

const FEES = {
  [METRIC.CREATOR_FEES]: "Creator's part of the Montra trading fee, in HYPE, counted when each YTR trade happens.",
  [SEED_LP_FEES]: "HYPE LP fees earned by the YTR pool's seed liquidity and paid to the creator, counted when harvested.",
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  doublecounted: true, // the same fees are in dexs/montra
  allowNegativeValue: true, // staker rewards stream evenly, so they can exceed the creator fees of a quiet hour
  fetch,
  chains: [CHAIN.ELYSIUM],
  start: "2026-11-27",
  methodology,
  breakdownMethodology: {
    Fees: FEES,
    UserFees: FEES,
    Revenue: FEES,
    ProtocolRevenue: {
      [FEES_TO_TEAM]: "Creator fees minus the HYPE streamed to YTR stakers in the same period.",
    },
    HoldersRevenue: {
      [FEES_TO_STAKERS]: "HYPE added to the YTR staking vault.",
    },
  },
};

export default adapter;
