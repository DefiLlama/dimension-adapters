import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import fetchURL from "../../utils/fetchURL";

// YeNo's Polymarket Perps builder profile address (public on Polymarket builder-stats).
// Max builder fee rate configured by YeNo: 0.1% (10 bps).
const YENO_PERPS_BUILDER = "0xB299BB58Be204DD53A080cE4798523f8771DaE27";

// Calendar-day aggregates from YeNo's public API (backed by attributed builder fills).
// Half-open [start_timestamp, end_timestamp) in unix seconds — same shape as telegram-wallet-perps.
const BUILDER_STATS = (startSec: number, endSec: number) =>
  `https://api.yeno.trade/api/perps/builder-stats?start_timestamp=${startSec}&end_timestamp=${endSec}`;

const BUILDER_FEES = "Polymarket Perps Builder Fees";

export const fetch = async (options: FetchOptions) => {
  const stats = await fetchURL(
    BUILDER_STATS(options.startTimestamp, options.endTimestamp),
  );

  const volume = Number(stats?.volume ?? 0);
  const builderFee = Number(stats?.builder_fee ?? 0);

  if (!Number.isFinite(volume) || volume < 0) {
    throw new Error(`yeno-perps: invalid volume from builder-stats (${volume})`);
  }
  if (!Number.isFinite(builderFee) || builderFee < 0) {
    throw new Error(
      `yeno-perps: invalid builder_fee from builder-stats (${builderFee})`,
    );
  }

  const dailyVolume = options.createBalances();
  dailyVolume.addUSDValue(volume);

  const dailyFees = options.createBalances();
  dailyFees.addUSDValue(builderFee, BUILDER_FEES);

  return {
    dailyVolume,
    dailyFees,
    dailyRevenue: dailyFees,
    dailyProtocolRevenue: dailyFees,
  };
};

const methodology = {
  Volume:
    "USD notional of Polymarket Perps fills attributed to YeNo's builder address for the calendar day (UTC), from YeNo's public builder-stats API. Each attributed fill is counted once (maker or taker for that builder order), including zero-builder-fee fills.",
  Fees:
    "Builder fees earned by YeNo on attributed Polymarket Perps fills (builder_fee) for the calendar day (UTC). Excludes Polymarket exchange fees.",
  Revenue:
    "All Polymarket Perps builder fees attributed to YeNo are kept by YeNo.",
  ProtocolRevenue:
    "All Polymarket Perps builder fees attributed to YeNo are kept by YeNo.",
};

const breakdownMethodology = {
  Fees: {
    [BUILDER_FEES]:
      "Builder fees paid on Polymarket Perps fills tagged with YeNo's builder address.",
  },
  Revenue: {
    [BUILDER_FEES]:
      "Builder fees collected by YeNo from Polymarket Perps.",
  },
  ProtocolRevenue: {
    [BUILDER_FEES]:
      "Builder fees collected by YeNo from Polymarket Perps.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: false,
  fetch,
  // Matching and fee accrual are off-chain; Polygon only sees deposits/withdrawals/state roots
  // (same venue model as dexs/polymarket-perps).
  chains: [CHAIN.OFF_CHAIN],
  // First YeNo-attributed Polymarket Perps builder fill (UTC).
  start: "2026-11-12",
  doublecounted: true, // already counted in polymarket-perps venue volume
  methodology,
  breakdownMethodology,
};

export default adapter;
