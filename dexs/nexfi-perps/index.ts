import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { fetchBuilderCodeDataV2 } from "../../helpers/hyperliquid-v2";
import { httpGet } from "../../utils/fetchURL";

// NexFi (https://nexfiapp.com, https://x.com/NexFiappDeFi): non-custodial trading bots (grid, builder and rotation bots) that place
// orders with the user's own exchange key and NexFi's builder code on Hyperliquid and Ondo Perps.
//
// Hyperliquid: every bot order carries the builder address below (0.03%), read from the Hyperliquid indexer.
// Ondo Perps: every bot order carries the builder code "nexfi". Ondo serves a builder's totals only to the owner of the code
// (GET /v1/builder_code/stats, API key required), so NexFi republishes those unmodified daily totals (UTC) without a key.

const HL_BUILDER = "0xf05c28e8bbd6c41c6815692fab0cedb2650af171";
const ONDO_DAILY = "https://nexfiapp.com/defillama/ondo";

const HL_LABEL = "Hyperliquid Builder Code Fees";
const ONDO_LABEL = "Ondo Perps Builder Code Fees";

const fetchHyperliquid = async (options: FetchOptions) => {
  const data = await fetchBuilderCodeDataV2({ options, builderAddresses: [HL_BUILDER], market: "perps" });
  const dailyFees = options.createBalances();
  dailyFees.add(data.dailyFees, HL_LABEL);
  return { dailyVolume: data.dailyVolume, dailyFees };
};

const fetchOndo = async (options: FetchOptions) => {
  const { days } = await httpGet(ONDO_DAILY);
  const day = days.find((d: { day: string }) => d.day === options.dateString);
  // a day is published once it is complete, a missing day is an error and never a zero
  if (!day) throw new Error(`NexFi: no Ondo builder totals for ${options.dateString} yet`);

  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  dailyVolume.addUSDValue(day.volumeUsd);
  dailyFees.addUSDValue(day.feesUsd, ONDO_LABEL);
  return { dailyVolume, dailyFees };
};

const adapter: SimpleAdapter = {
  version: 1, // both sources serve daily summaries
  doublecounted: true, // the trades are already counted in the Hyperliquid and Ondo Perps listings
  // Gross fees only: part of the builder fees can go to referrers and neither source reports that split,
  // so no revenue or supply-side figure is given.
  skipBreakdownValidation: true,
  adapter: {
    // first day with fills in Hyperliquid's daily builder archive
    [CHAIN.HYPERLIQUID]: { fetch: fetchHyperliquid, start: "2026-12-26" },
    // builder code activated
    [CHAIN.OFF_CHAIN]: { fetch: fetchOndo, start: "2026-12-10" },
  },
  methodology: {
    Volume: "Executed notional of perpetual orders placed by NexFi's bots for its users on Hyperliquid and Ondo Perps with NexFi's builder code. Counts every fill that carries the builder code, maker and taker, the same way as the other Hyperliquid builder code listings, because the bots mostly use resting limit orders. Includes the rotation bot, which holds opposite index positions and flips them with resting limit orders.",
    Fees: "Builder code fees NexFi users pay on those orders, on top of the exchange's own trading fee. Excludes the exchanges' trading fees.",
  },
  breakdownMethodology: {
    Fees: {
      [HL_LABEL]: "Builder code fees on orders placed by NexFi's bots on Hyperliquid.",
      [ONDO_LABEL]: "Builder code fees on orders placed by NexFi's bots on Ondo Perps.",
    },
  },
};

export default adapter;
