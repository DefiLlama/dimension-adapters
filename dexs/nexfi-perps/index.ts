import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { fetchBuilderCodeDataV2 } from "../../helpers/hyperliquid-v2";
import { httpGet } from "../../utils/fetchURL";

// it funds the wallet that owns NexFi's Hyperliquid referral code NEXFI
const HL_BUILDER_ADDRESS = "0xf05c28e8bbd6c41c6815692fab0cedb2650af171";
// published by NexFi, Ondo serves builder totals only to the code's owner (GET /v1/builder_code/stats)
const ONDO_DAILY_URL = "https://nexfiapp.com/defillama/ondo";

const LABELS = {
  HYPERLIQUID: "Hyperliquid Builder Code Fees",
  ONDO: "Ondo Perps Builder Code Fees",
};

const fetchHyperliquid = async (options: FetchOptions) => {
  const { dailyVolume, dailyFees: builderFees } = await fetchBuilderCodeDataV2({ options, builderAddresses: [HL_BUILDER_ADDRESS], market: "perps" });
  const dailyFees = options.createBalances();
  dailyFees.add(builderFees, LABELS.HYPERLIQUID);
  return { dailyVolume, dailyFees };
};

const fetchOndo = async (options: FetchOptions) => {
  const { days } = await httpGet(ONDO_DAILY_URL);
  const day = days.find(({ day }: { day: string }) => day === options.dateString);
  // the farming bot split is null when NexFi can't derive it (2026-12-17)
  if (day?.airdropFarmingBotVolumeUsd == null) throw new Error(`NexFi: no Ondo totals with a farming bot split for ${options.dateString}`);

  // the Airdrop Farming Bot keeps swapping opposite US100/US500 positions only to create volume
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  dailyVolume.addUSDValue(day.volumeUsd - day.airdropFarmingBotVolumeUsd);
  dailyFees.addUSDValue(day.feesUsd - day.airdropFarmingBotFeesUsd, LABELS.ONDO);
  return { dailyVolume, dailyFees };
};

const adapter: SimpleAdapter = {
  version: 1, // both sources serve daily summaries
  doublecounted: true, // the trades are already counted in the Hyperliquid and Ondo Perps listings
  skipBreakdownValidation: true, // referrers get part of the fees and NexFi doesn't publish the split, so no revenue
  adapter: {
    [CHAIN.HYPERLIQUID]: { fetch: fetchHyperliquid, start: "2026-12-26" },
    [CHAIN.OFF_CHAIN]: { fetch: fetchOndo, start: "2026-12-10" },
  },
  methodology: {
    Volume: "Value of the perpetual futures trades that NexFi's trading bots place for its users on Hyperliquid and Ondo Perps. Excludes NexFi's Airdrop Farming Bot on Ondo Perps, which trades only to create volume.",
    Fees: "Fees that NexFi users pay to NexFi on top of the exchange's own trading fee, on bot trades placed on Hyperliquid and Ondo Perps. Excludes fees from NexFi's Airdrop Farming Bot on Ondo Perps, which trades only to create volume.",
  },
  breakdownMethodology: {
    Fees: {
      [LABELS.HYPERLIQUID]: "Builder fee that NexFi users pay on top of Hyperliquid's trading fee, on perpetual trades placed by NexFi's bots.",
      [LABELS.ONDO]: "Builder fee that NexFi users pay on top of Ondo Perps' trading fee, on perpetual trades placed by NexFi's bots, excluding the Airdrop Farming Bot.",
    },
  },
};

export default adapter;
