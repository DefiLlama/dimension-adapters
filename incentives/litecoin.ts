import { FetchOptions, ProtocolType, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

const INITIAL_REWARD = 50;
const BLOCKS_PER_HALVING = 840_000;
const BLOCK_TIME = 150;

const HALVING_TIMESTAMPS = [
  Date.UTC(2011, 9, 7) / 1000, // Genesis Block
  Date.UTC(2015, 7, 25) / 1000, // 840k
  Date.UTC(2019, 7, 5) / 1000, // 1,680k
  Date.UTC(2023, 7, 2) / 1000, // 2,520k
];

// Reference point from the chain: height, time, and total supply at that block
const ANCHOR = {
  block: 3_219_196,
  timestamp: 1795615689, // 2026-11-25 14:08:09 UTC
  supply: 77_868_036.82,
};

const LABEL_MINING = "Mining rewards";

type LinearSegment = { start: number; end: number; amount: number };

const buildSegments = (): LinearSegment[] => {
  const segments: LinearSegment[] = [];
  let reward = INITIAL_REWARD;
  let mined = 0;

  for (let i = 0; i < HALVING_TIMESTAMPS.length - 1; i++) {
    const qty = reward * BLOCKS_PER_HALVING;
    segments.push({
      start: HALVING_TIMESTAMPS[i],
      end: HALVING_TIMESTAMPS[i + 1],
      amount: qty,
    });
    mined += qty;
    reward /= 2;
  }

  // Current halving period: mined up to anchor, then remaining blocks at target block time
  const nextHalvingBlock = HALVING_TIMESTAMPS.length * BLOCKS_PER_HALVING;
  const blocksLeft = nextHalvingBlock - ANCHOR.block - 1;
  let cursor = ANCHOR.timestamp + blocksLeft * BLOCK_TIME;

  segments.push(
    {
      start: HALVING_TIMESTAMPS[HALVING_TIMESTAMPS.length - 1],
      end: ANCHOR.timestamp,
      amount: ANCHOR.supply - mined,
    },
    {
      start: ANCHOR.timestamp,
      end: cursor,
      amount: blocksLeft * reward,
    },
  );

  // Subsequent halvings at target 150s block time
  const halvingDuration = BLOCKS_PER_HALVING * BLOCK_TIME;
  for (let i = 0; i < 20; i++) {
    reward /= 2;
    segments.push({
      start: cursor,
      end: cursor + halvingDuration,
      amount: reward * BLOCKS_PER_HALVING,
    });
    cursor += halvingDuration;
  }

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
    dailyTokenIncentives.addCGToken("litecoin", amount, LABEL_MINING);
  }

  return { dailyTokenIncentives };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  protocolType: ProtocolType.CHAIN,
  fetch,
  chains: [CHAIN.LITECOIN],
  start: "2011-10-07",
  methodology: {
    TokenIncentives:
      "Tracks LTC block mining rewards based on Litecoin's 840,000-block halving schedule anchored to on-chain supply at block 3,219,196.",
  },
  breakdownMethodology: {
    TokenIncentives: {
      [LABEL_MINING]:
        "LTC block rewards issued to miners per halving epoch.",
    },
  },
};

export default adapter;
