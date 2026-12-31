import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { fetchCandleVolume } from "../helpers/layerzero-atlas";

// Spot markets of LayerZero ATLAS; its perps are listed as layerzero-atlas-perps (custody notes there).

const fetch = async (options: FetchOptions) => ({ dailyVolume: await fetchCandleVolume(options, "spot") });

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.LAYERZERO_ZERO],
  start: "2026-11-29",
  methodology: {
    Volume: "Notional value of spot trades matched on the LayerZero ATLAS order book, each trade counted once. Excludes perpetual markets.",
  },
};

export default adapter;
