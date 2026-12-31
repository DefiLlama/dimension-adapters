import { FetchOptions, ProtocolType, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import fetchURL from "../utils/fetchURL";

// Consensus block subsidy formula from https://github.com/pearl-research-labs/pearl/blob/master/node/blockchain/validate.go
const TOTAL_SUPPLY = 2_100_000_000;
const EMISSION_CONSTANT = 650_226; // 4 years of 194s target blocks
const minted = (height: number) => (TOTAL_SUPPLY * height) / (height + EMISSION_CONSTANT);

const PEARLCHAIN_API = "https://pearlchain.live/api/explorer";
const PRL_COINGECKO_ID = "pearl-2";

const LABEL_MINING = "Mining Rewards";

type TipInfo = { blockHeight: number; tipTime: number; avgBlockSecs: number };

const TIP_TTL_MS = 60_000;
let tipInfoCache: { at: number; info: TipInfo } | null = null;
const blockTimeCache = new Map<number, number>();
const blockTimeInFlight = new Map<number, Promise<number>>();
const heightBeforeCache = new Map<number, number>();
const heightBeforeInFlight = new Map<number, Promise<number>>();

const getBlockTime = (height: number): Promise<number> => {
  const cached = blockTimeCache.get(height);
  if (cached !== undefined) return Promise.resolve(cached);
  const pending = blockTimeInFlight.get(height);
  if (pending) return pending;
  const request = fetchURL(`${PEARLCHAIN_API}/block/${height}`)
    .then((block) => {
      const time = Number(block?.time);
      if (!Number.isFinite(time) || time <= 0) {
        throw new Error(`Pearl incentives: invalid block time for height ${height}`);
      }
      blockTimeCache.set(height, time);
      return time;
    })
    .finally(() => blockTimeInFlight.delete(height));
  blockTimeInFlight.set(height, request);
  return request;
};

const getTipInfo = async (): Promise<TipInfo> => {
  if (tipInfoCache && Date.now() - tipInfoCache.at < TIP_TTL_MS) return tipInfoCache.info;
  const stats = await fetchURL(`${PEARLCHAIN_API}/stats`);
  const blockHeight = Number(stats?.blockHeight);
  const tipTime = Number(stats?.tipTime);
  const avgBlockSecs = Number(stats?.avgBlockSecs ?? stats?.targetBlockSecs);
  if (
    !Number.isFinite(blockHeight) || blockHeight <= 0 ||
    !Number.isFinite(tipTime) || tipTime <= 0 ||
    !Number.isFinite(avgBlockSecs) || avgBlockSecs <= 0
  ) {
    throw new Error(`Pearl incentives: invalid stats from ${PEARLCHAIN_API}/stats`);
  }
  const info = { blockHeight, tipTime, avgBlockSecs };
  tipInfoCache = { at: Date.now(), info };
  blockTimeCache.set(blockHeight, tipTime);
  return info;
};

// Last block height strictly before `boundary` (unix seconds). Starts from the block times
// already read (or the tip) and steps by the chain's average block interval, so a nearby
// boundary resolves in a few block reads instead of a binary search over the whole chain.
const heightBefore = (boundary: number, tip: TipInfo): Promise<number> => {
  const cached = heightBeforeCache.get(boundary);
  if (cached !== undefined) return Promise.resolve(cached);
  const pending = heightBeforeInFlight.get(boundary);
  if (pending) return pending;

  const request = (async () => {
    let lo = 0;
    let hi = tip.blockHeight;
    for (const [height, time] of blockTimeCache) {
      if (time < boundary && height > lo) lo = height;
      if (time >= boundary && height < hi) hi = height;
    }

    if (hi - lo > 1) {
      const loTime = lo > 0 ? blockTimeCache.get(lo)! : null;
      const hiTime = hi < tip.blockHeight ? blockTimeCache.get(hi)! : null;
      let probe: number;
      if (loTime !== null && hiTime !== null && hiTime > loTime) {
        probe = lo + Math.floor(((boundary - loTime) * (hi - lo)) / (hiTime - loTime));
      } else if (loTime !== null) {
        probe = lo + Math.round((boundary - loTime) / tip.avgBlockSecs);
      } else if (hiTime !== null) {
        probe = hi - Math.round((hiTime - boundary) / tip.avgBlockSecs);
      } else {
        probe = tip.blockHeight - Math.round((tip.tipTime - boundary) / tip.avgBlockSecs);
      }

      let previous: { height: number; time: number } | null = null;
      for (let i = 0; i < 12 && hi - lo > 1; i++) {
        const height = Math.min(Math.max(probe, lo + 1), hi - 1);
        const time = await getBlockTime(height);
        if (time < boundary) lo = height;
        else hi = height;
        if (hi - lo <= 1) break;
        // Step by the local block rate measured between the last two reads (the early chain ran
        // blocks seconds apart, long before the current average); fall back to that average.
        let next: number | null = null;
        if (previous && Math.abs(time - previous.time) >= 600) {
          const blocksPerSecond = (height - previous.height) / (time - previous.time);
          if (Number.isFinite(blocksPerSecond) && blocksPerSecond > 0) {
            next = Math.round(height + (boundary - time) * blocksPerSecond);
          }
        }
        if (next === null) {
          const step = Math.max(1, Math.round(Math.abs(boundary - time) / tip.avgBlockSecs));
          next = time < boundary ? height + step : height - step;
        }
        previous = { height, time };
        probe = next <= lo || next >= hi ? Math.floor((lo + hi) / 2) : next;
      }
    }

    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2);
      if ((await getBlockTime(mid)) < boundary) lo = mid;
      else hi = mid;
    }

    heightBeforeCache.set(boundary, lo);
    return lo;
  })().finally(() => heightBeforeInFlight.delete(boundary));
  heightBeforeInFlight.set(boundary, request);
  return request;
};

const getWindowHeights = async (options: FetchOptions): Promise<{ startHeight: number; endHeight: number }> => {
  const tip = await getTipInfo();
  const startHeight = await heightBefore(options.startTimestamp, tip);
  const endHeight = await heightBefore(options.endTimestamp, tip);
  return { startHeight, endHeight };
};

const fetch = async (options: FetchOptions) => {
  const dailyTokenIncentives = options.createBalances();

  const { startHeight, endHeight } = await getWindowHeights(options);
  if (endHeight > startHeight) {
    const amount = minted(endHeight) - minted(startHeight);
    if (amount > 0) {
      dailyTokenIncentives.addCGToken(PRL_COINGECKO_ID, amount, LABEL_MINING);
    }
  }

  return { dailyTokenIncentives };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  protocolType: ProtocolType.CHAIN,
  fetch,
  chains: [CHAIN.PEARL],
  start: "2026-04-27",
  methodology: {
    TokenIncentives:
      "Tracks PRL block subsidy paid to miners, calculated from block heights using the consensus subsidy formula minted(H) = 2.1B * H / (H + 650,226). Transaction fees are excluded.",
  },
  breakdownMethodology: {
    TokenIncentives: {
      [LABEL_MINING]:
        "PRL block subsidy minted to miners across blocks mined in the period, with block heights resolved from pearlchain.live block timestamps.",
    },
  },
};

export default adapter;
