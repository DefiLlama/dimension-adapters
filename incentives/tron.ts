import { FetchOptions, ProtocolType, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { fetchURLAutoHandleRateLimit } from "../utils/fetchURL";
import { sleep } from "../utils/utils";

const LABEL_BLOCK_REWARDS = "Block rewards";
const LABEL_VOTING_REWARDS = "Voting rewards";

const TRONGRID = "https://api.trongrid.io";
// public TronGrid 429s for longer than the default 3 tries, 5 s apart (same setting as fees/justlend.ts)
const TRONGRID_TRIES = 12;
// keyless TronGrid 429s on bursts: leave 1.1 s between calls and let the retries absorb the rest
const TRONGRID_SPACING_MS = 1100;
const SLOT_MS = 3000; // one block slot every 3 seconds
const SUN_PER_TRX = 1e6;

// Every block pays two rewards, set by the chain parameters getWitnessPayPerBlock and getWitness127PayPerBlock
// (java-tron Manager.payReward). java-tron pays a block's reward before it applies proposals, so the block
// stamped at a proposal's expiry is the last at the old rates: block 14,228,705 (2019-11-05 06:00:00 UTC) for
// proposal #27 and block 73,045,996 (2025-06-13 06:00:00 UTC) for proposal #102.
// https://tronprotocol.github.io/documentation-en/mechanism-algorithm/sr/#block-production-rewards-and-voting-rewards
const PROPOSAL_102_FIRST_BLOCK = 73_045_997;
const PROPOSAL_102_FIRST_BLOCK_MS = 1749794409000; // 2025-06-13 06:00:09 UTC
// TRX per block, from the first block at each pair of rates
const REWARDS = [
  { firstBlock: 14_228_706, block: 16, voting: 160 }, // proposal #27
  { firstBlock: PROPOSAL_102_FIRST_BLOCK, block: 8, voting: 128 }, // proposal #102
];
const LATEST_REWARDS = REWARDS[REWARDS.length - 1];

// one queue for the whole process, so windows that run side by side still leave the spacing between calls
let queue: Promise<unknown> = Promise.resolve();
const getTronGrid = (path: string) => {
  const call = queue.then(async () => {
    await sleep(TRONGRID_SPACING_MS);
    return fetchURLAutoHandleRateLimit(`${TRONGRID}${path}`, TRONGRID_TRIES);
  });
  queue = call.catch(() => undefined);
  return call;
};

// The rates above are dated by block, so a later proposal needs a new entry there. Fail loudly when the chain's
// current parameters no longer match the last entry instead of counting at stale rates.
const assertRewardsUnchanged = async () => {
  const res = await getTronGrid("/wallet/getchainparameters");
  if (!Array.isArray(res?.chainParameter)) throw new Error("TronGrid returned no chain parameters");
  const sun = (key: string) => res.chainParameter.find((item: any) => item.key === key)?.value;
  const block = sun("getWitnessPayPerBlock");
  const voting = sun("getWitness127PayPerBlock");
  if (block !== LATEST_REWARDS.block * SUN_PER_TRX || voting !== LATEST_REWARDS.voting * SUN_PER_TRX) {
    throw new Error(`Tron rewards are now ${block} and ${voting} sun per block: add the new rates and their first block`);
  }
};

type Header = { number: number; timestamp: number };

// Header of block `block`, or of the latest block when none is given. Timestamps are in milliseconds.
const getHeader = async (block?: number): Promise<Header> => {
  const res = await getTronGrid(`/wallet/getblock?detail=false${block === undefined ? "" : `&id_or_num=${block}`}`);
  const header = res?.block_header?.raw_data;
  if (!header?.timestamp || (block !== undefined && header.number !== block)) {
    throw new Error(`TronGrid returned no block ${block ?? "head"}`);
  }
  return header;
};

// First block stamped at or after `targetMs`, which the head must already have passed. Two slots are skipped
// at every maintenance, producers miss others, and on 2020-11-01 the chain stood still for two hours across
// midnight, so the height cannot be computed from the time. `low` is always stamped before the target and
// `high` at or after it, so every probe narrows the bracket: step by the remaining time gap, and halve the
// bracket if eight steps have not settled it.
const getFirstBlockAtOrAfter = async (targetMs: number, estimate: number, head: Header): Promise<number> => {
  let low = 1; // stamped 2018-06-25, before `start`
  let high = head.number;
  let guess = estimate;
  for (let probes = 0; high - low > 1; probes++) {
    const block = Math.min(Math.max(guess, low + 1), high - 1);
    const { timestamp } = await getHeader(block);
    if (timestamp < targetMs) low = block;
    else high = block;
    guess = probes < 8 ? block + Math.round((targetMs - timestamp) / SLOT_MS) : Math.floor((low + high) / 2);
  }
  return high;
};

const fetch = async (options: FetchOptions) => {
  const dailyTokenIncentives = options.createBalances();

  const startMs = options.startTimestamp * 1000;
  const endMs = options.endTimestamp * 1000;
  const head = await getHeader();
  if (head.timestamp < endMs) throw new Error(`Tron has no block at or after ${new Date(endMs).toISOString()} yet`);
  const fromBlock = await getFirstBlockAtOrAfter(
    startMs,
    PROPOSAL_102_FIRST_BLOCK + Math.floor((startMs - PROPOSAL_102_FIRST_BLOCK_MS) / SLOT_MS),
    head,
  );
  const toBlock = await getFirstBlockAtOrAfter(endMs, fromBlock + Math.floor((endMs - startMs) / SLOT_MS), head);

  if (fromBlock < REWARDS[0].firstBlock) throw new Error("Tron rewards before proposal #27 are not covered");
  // only the last entry can be out of date
  if (toBlock > LATEST_REWARDS.firstBlock) await assertRewardsUnchanged();

  // blocks fromBlock .. toBlock - 1 were produced in the window
  let blockRewards = 0;
  let votingRewards = 0;
  REWARDS.forEach((rewards, i) => {
    const blocks = Math.min(toBlock, REWARDS[i + 1]?.firstBlock ?? Infinity) - Math.max(fromBlock, rewards.firstBlock);
    if (blocks <= 0) return;
    blockRewards += blocks * rewards.block;
    votingRewards += blocks * rewards.voting;
  });
  dailyTokenIncentives.addCGToken("tron", blockRewards, LABEL_BLOCK_REWARDS);
  dailyTokenIncentives.addCGToken("tron", votingRewards, LABEL_VOTING_REWARDS);

  return { dailyTokenIncentives };
};

const adapter: SimpleAdapter = {
  version: 2,
  // a window costs about ten spaced TronGrid calls whatever its length, so hourly slices would make a
  // backfill 24 times longer without adding anything: the rewards are a fixed amount per block
  pullHourly: false,
  fetch,
  chains: [CHAIN.TRON],
  start: "2019-11-06",
  protocolType: ProtocolType.CHAIN,
  methodology: {
    TokenIncentives:
      "TRX issued by the network with every block, counted from block heights: a block production reward for the Super Representative that produced it and a voting reward split among the 127 most-voted Super Representatives and partners, each of which passes its rewards on to its voters after a commission.",
  },
  breakdownMethodology: {
    TokenIncentives: {
      [LABEL_BLOCK_REWARDS]:
        "TRX issued to the Super Representative that produces each block and to its voters: 16 TRX per block until 13 June 2025, 8 TRX since.",
      [LABEL_VOTING_REWARDS]:
        "TRX issued with each block to the 127 most-voted Super Representatives and partners and to their voters, in proportion to votes: 160 TRX per block until 13 June 2025, 128 TRX since.",
    },
  },
};

export default adapter;
