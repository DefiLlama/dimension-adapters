
import { FetchOptions, ProtocolType, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import fetchURL from "../utils/fetchURL";

// Consensus block subsidy formula from https://github.com/pearl-research-labs/pearl/blob/master/node/blockchain/validate.go
const TOTAL_SUPPLY = 2_100_000_000;
const EMISSION_CONSTANT = 650_226; // 4 years of 194s target blocks
const minted = (height: number) => (TOTAL_SUPPLY * height) / (height + EMISSION_CONSTANT);

const PRLSCAN_API = "https://api.prlscan.com/v1/analytics";
const PEARLCHAIN_API = "https://pearlchain.live/api/explorer";
const PRL_COINGECKO_ID = "pearl-2";
const WINDOW_DAYS = 100; // prlscan daily-transactions max range

const LABEL_MINING = "Mining Rewards";

const blockTimeCache = new Map<number, number>();

const getBlockTime = async (height: number): Promise<number> => {
  const cached = blockTimeCache.get(height);
  if (cached !== undefined) return cached;
  const block = await fetchURL(`${PEARLCHAIN_API}/block/${height}`);
  const time = Number(block?.time);
  if (!Number.isFinite(time) || time <= 0) {
    throw new Error(`Pearl incentives: invalid block time for height ${height}`);
  }
  blockTimeCache.set(height, time);
  return time;
};

// Last block height strictly before `boundary` (unix seconds)
const heightBefore = async (
  boundary: number,
  lo: number,
  hi: number,
  gallop = false,
): Promise<number> => {
  if (lo >= hi) return lo;
  if ((await getBlockTime(hi)) < boundary) return hi;
  if (lo === 0 && (await getBlockTime(1)) >= boundary) return 0;

  let low = Math.max(lo, 1);
  let high = hi;

  if (gallop) {
    let upper = Math.min(low + 64, hi);
    let step = 64;
    while (upper < hi && (await getBlockTime(upper)) < boundary) {
      low = upper;
      step *= 2;
      upper = Math.min(upper + step, hi);
    }
    high = upper;
  }

  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2);
    if ((await getBlockTime(mid)) < boundary) low = mid;
    else high = mid;
  }
  return low;
};

const getWindowHeights = async (options: FetchOptions): Promise<{ startHeight: number; endHeight: number }> => {
  const summary = await fetchURL(`${PRLSCAN_API}/summary?window_blocks=1`);
  const tip = Number(summary?.latest_height);
  if (!Number.isFinite(tip) || tip <= 0) {
    throw new Error(`Pearl incentives: invalid latest_height from ${PRLSCAN_API}/summary`);
  }

  // Fast path: full UTC day within prlscan's 100-day daily-transactions window
  const isFullUtcDay =
    options.startTimestamp % 86400 === 0 && options.endTimestamp - options.startTimestamp === 86400;
  if (isFullUtcDay) {
    const daily = await fetchURL(`${PRLSCAN_API}/daily-transactions?days=${WINDOW_DAYS}`);
    const items: Array<{ day: string; block_count: number }> = daily?.items ?? [];
    if (items.length > 1) {
      let height = tip - items.reduce((sum, d) => sum + Number(d.block_count), 0);
      // Skip the final item because it is the current partial UTC day
      for (let i = 0; i < items.length - 1; i++) {
        const startHeight = height;
        const endHeight = height + Number(items[i].block_count);
        if (items[i].day === options.dateString) {
          return { startHeight, endHeight };
        }
        height = endHeight;
      }
    }
  }

  // General path: works for hourly windows and historical days before the 100-day prlscan window
  const startHeight = await heightBefore(options.startTimestamp, 0, tip);
  const endHeight = await heightBefore(options.endTimestamp, startHeight, tip, true);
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
        "PRL block subsidy minted to miners across blocks mined in the period using daily block counts from prlscan.com and block timestamps from pearlchain.live.",
    },
  },
};

export default adapter;
