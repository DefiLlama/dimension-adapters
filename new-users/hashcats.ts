import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// HASHCATS — first-time miners on Robinhood Chain (chainId 4663).
//
// Mining is the only way into this protocol: a cat cannot be bought from the
// collection, only mined, and everything else a user can do - claiming rent,
// burning a cat - requires owning one first. So an address mining its first cat
// is an address arriving at the protocol for the first time.
const COLLECTION = "0xca75df55cc9c476db27a7375d1fc8e794cf80721";

// The block the collection's code appears in. Nothing it emits can predate it.
// The first cat is mined a few minutes later, in block 60415844.
const FROM_BLOCK = 60412470;

const MINED = "event Mined(uint256 indexed tokenId, address indexed miner, uint256 seed, uint256 work, bytes32 anchor, uint256 target, uint256 nonce, uint256 unique)";

const fetch = async (options: FetchOptions) => {
  const mined = await options.getLogs({ target: COLLECTION, eventAbi: MINED });
  const miners = new Set(mined.map((log) => log.miner));
  const startBlock = await options.getFromBlock();

  // the full Mined history is small (under 10,000 events by December 2026) and only read when someone mined in the window
  if (miners.size && startBlock > FROM_BLOCK) {
    const earlier = await options.getLogs({ target: COLLECTION, eventAbi: MINED, fromBlock: FROM_BLOCK, toBlock: startBlock - 1 });
    earlier.forEach((log) => miners.delete(log.miner));
  }

  return { dailyNewUsers: miners.size };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ROBINHOOD],
  start: "2026-09-11",
  methodology:
    "Counts addresses that mined their first HASHCATS cat during the day. Mining is the only entry point into the protocol - cats cannot be bought from the collection, and claiming rent or burning a cat both require owning one - so a first-time miner is a first-time user. First-seen is the earliest Mined event for each miner on the collection since it was deployed.",
};

export default adapter;
