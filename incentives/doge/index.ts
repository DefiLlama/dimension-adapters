import { FetchOptions, ProtocolType, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";

// Mirrors DefiLlama/emissions-adapters protocols/doge.ts
// Block 145,000 occurred at 2014-03-17T22:17:59Z
const BLOCK_145000_TIMESTAMP = Date.UTC(2014, 2, 17, 22, 17, 59) / 1000;
const BLOCK_TIME = 60;

const getTimestampForBlock = (blockNumber: number): number =>
  BLOCK_145000_TIMESTAMP + (blockNumber - 145_000) * BLOCK_TIME;

// Reference point from the chain: height, time, and total supply at that block.
// Supply at a later block is this plus 10,000 DOGE per block.
const ANCHOR = {
  block: 6_472_357,
  timestamp: 1795616006, // 2026-11-25 14:13:26 UTC
  supply: 156_896_076_384,
};

const FIXED_REWARD_START_BLOCK = 600_000;
const FIXED_REWARD = 10_000;
const PROJECTION_END_BLOCK = 12_500_000;

const LABEL_MINING = "Mining rewards";

type BlockScheduleEntry = {
  startBlock: number;
  endBlock: number;
  maxReward?: number;
  reward?: number;
};

type LinearSegment = { start: number; end: number; amount: number };

const EARLY_SCHEDULE: BlockScheduleEntry[] = [
  { startBlock: 1, endBlock: 99_999, maxReward: 1_000_000 },
  { startBlock: 100_000, endBlock: 144_999, maxReward: 500_000 },
  { startBlock: 145_000, endBlock: 199_999, reward: 250_000 },
  { startBlock: 200_000, endBlock: 299_999, reward: 125_000 },
  { startBlock: 300_000, endBlock: 399_999, reward: 62_500 },
  { startBlock: 400_000, endBlock: 499_999, reward: 31_250 },
  { startBlock: 500_000, endBlock: 599_999, reward: 15_625 },
];

const blockCount = (s: BlockScheduleEntry) => s.endBlock - s.startBlock + 1;

const buildSegments = (): LinearSegment[] => {
  // Random-reward blocks are assumed to average half the maximum, then scaled so that the
  // supply before block 600,000 matches what the anchor implies.
  const fixedEarly = EARLY_SCHEDULE.reduce((sum, s) => sum + (s.reward ?? 0) * blockCount(s), 0);
  const randomExpected = EARLY_SCHEDULE.reduce((sum, s) => sum + ((s.maxReward ?? 0) / 2) * blockCount(s), 0);
  const minedSinceFixed = (ANCHOR.block - FIXED_REWARD_START_BLOCK + 1) * FIXED_REWARD;
  const randomFactor = (ANCHOR.supply - minedSinceFixed - fixedEarly) / randomExpected;

  const segments: LinearSegment[] = EARLY_SCHEDULE.map((s) => ({
    start: getTimestampForBlock(s.startBlock),
    end: getTimestampForBlock(s.endBlock),
    amount: blockCount(s) * (s.reward ?? (s.maxReward! / 2) * randomFactor),
  }));

  // Blocks since 600,000 have taken longer than the 60s target on average, so the
  // projection uses the observed average block time.
  const fixedStart = getTimestampForBlock(FIXED_REWARD_START_BLOCK);
  const avgBlockTime = (ANCHOR.timestamp - fixedStart) / (ANCHOR.block - FIXED_REWARD_START_BLOCK);
  const projectionEnd = ANCHOR.timestamp + (PROJECTION_END_BLOCK - ANCHOR.block) * avgBlockTime;

  segments.push(
    {
      start: fixedStart,
      end: ANCHOR.timestamp,
      amount: minedSinceFixed,
    },
    {
      start: ANCHOR.timestamp,
      end: projectionEnd,
      amount: (PROJECTION_END_BLOCK - ANCHOR.block) * FIXED_REWARD,
    },
  );

  return segments;
};

const SEGMENTS = buildSegments();

const fetch = async (options: FetchOptions) => {
  const dailyTokenIncentives = options.createBalances();

  let amount = 0;
  for (const seg of SEGMENTS) {
    const overlapStart = Math.max(seg.start, options.startTimestamp);
    const overlapEnd = Math.min(seg.end, options.endTimestamp);
    if (overlapEnd > overlapStart && seg.end > seg.start) {
      amount += (seg.amount * (overlapEnd - overlapStart)) / (seg.end - seg.start);
    }
  }

  if (amount > 0) {
    dailyTokenIncentives.addCGToken("dogecoin", amount, LABEL_MINING);
  }

  return { dailyTokenIncentives };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  protocolType: ProtocolType.CHAIN,
  fetch,
  chains: [CHAIN.DOGE],
  start: "2013-12-08",
  methodology: {
    TokenIncentives:
      "Tracks DOGE block mining rewards based on Dogecoin's block reward schedule anchored to on-chain supply at block 6,472,357.",
  },
  breakdownMethodology: {
    TokenIncentives: {
      [LABEL_MINING]:
        "DOGE block rewards issued to miners per epoch (10,000 DOGE/block from block 600,000 onward).",
    },
  },
};

export default adapter;
