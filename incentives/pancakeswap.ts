import { ethers } from "ethers";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import fetchURL from "../utils/fetchURL";

const API_URL = "https://burn-stats.pancakeswap.com/data.json";
// CAKE token on BNB Chain (18 decimals)
const CAKE_TOKEN = "0x0E09FaBB73Bd3Ade0a17ECC321fD13a19e81cE82";

const LABEL_V3_FARMS = "v3 Farms";
const LABEL_V2_SS = "v2 + StableSwap";
const LABEL_INFINITY = "Infinity";
const LABEL_LOTTERY = "Lottery";

const PRODUCT_TO_LABEL: Record<string, string> = {
  "v3 Farms": LABEL_V3_FARMS,
  "v2 + SS": LABEL_V2_SS,
  "Infinity": LABEL_INFINITY,
  "Lottery": LABEL_LOTTERY,
};

const fetch = async (options: FetchOptions) => {
  const dailyTokenIncentives = options.createBalances();

  const data = await fetchURL(API_URL);
  const series: any[] = data?.mintTimeSeries;
  if (!Array.isArray(series) || series.length === 0) {
    throw new Error("PancakeSwap incentives: burn-stats API returned no mintTimeSeries data");
  }

  let maxTs = 0;
  const totalsByLabel: Record<string, number> = {};

  for (const entry of series) {
    const ts = Math.floor(Number(entry.timestamp) / 1000);
    if (ts > maxTs) maxTs = ts;

    const label = PRODUCT_TO_LABEL[entry.product];
    if (!label) continue;

    if (ts >= options.startTimestamp && ts < options.endTimestamp) {
      const mint = Number(entry.mint || 0);
      if (mint > 0) {
        totalsByLabel[label] = (totalsByLabel[label] || 0) + mint;
      }
    }
  }

  // mintTimeSeries is published weekly, so most daily windows contain no mint entries.
  // A daily window after the latest weekly timestamp is a zero-mint day, not an outage.
  if (maxTs === 0) {
    throw new Error(
      "PancakeSwap incentives: burn-stats API returned no valid mint timestamps",
    );
  }

  for (const [label, amount] of Object.entries(totalsByLabel)) {
    if (amount > 0) {
      dailyTokenIncentives.add(
        CAKE_TOKEN,
        ethers.parseUnits(amount.toFixed(18), 18),
        label,
      );
    }
  }

  return { dailyTokenIncentives };
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.BSC],
  start: "2021-09-01",
  methodology: {
    TokenIncentives:
      "Tracks CAKE token farming incentives minted for v3 Farms, v2 + StableSwap, Infinity, and Lottery via PancakeSwap burn-stats data.",
  },
  breakdownMethodology: {
    TokenIncentives: {
      [LABEL_V3_FARMS]:
        "CAKE rewards distributed to v3 AMM liquidity providers.",
      [LABEL_V2_SS]:
        "CAKE rewards distributed to v2 AMM and StableSwap liquidity providers.",
      [LABEL_INFINITY]:
        "CAKE rewards for Infinity protocol participants.",
      [LABEL_LOTTERY]:
        "CAKE minted for lottery prize pools.",
    },
  },
};

export default adapter;
