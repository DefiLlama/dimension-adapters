import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import fetchURL from "../../utils/fetchURL";

// Scallop Perp's public indexer API. `/volume` sums the USD notional of every order fill in [from, to)
// (filled_size * filled_price / 10^size_decimal), straight from indexed fills, independent of price bars.
// On-chain source, kept here so the adapter can be rebuilt if the API disappears:
// package 0xdd2794f696b4ee8616b8787c1ed2ef1d42c0efde912dc30cbae8a90fa25fc50a, event position::OrderFilledEvent
// (price with 9 decimals).
const BASE_URL = "https://perp.apis.scallop.io";

// First UTC day Scallop Perp volume is tracked from.
const START_DATE = "2026-12-18";

type VolumeResponse = {
  complete: boolean; // true once every fill up to `to` is indexed
  volume_usd: string; // USD as a decimal string
};

const fetch = async (options: FetchOptions) => {
  const { startTimestamp, endTimestamp } = options;

  // fetchURL throws on any non-2xx response, so an API failure fails the run instead of storing a false zero.
  const res: VolumeResponse = await fetchURL(`${BASE_URL}/volume?from=${startTimestamp}&to=${endTimestamp}`);

  // Fills for the window are not fully indexed yet: throw so the window is retried later.
  if (!res.complete) throw new Error(`scallop-perp: fills not fully indexed for ${startTimestamp}-${endTimestamp}`);

  const volume = Number(res.volume_usd);
  if (!Number.isFinite(volume)) throw new Error(`scallop-perp: invalid volume_usd ${res.volume_usd}`);

  const dailyVolume = options.createBalances();
  dailyVolume.addUSDValue(volume);
  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.SUI],
  start: START_DATE,
  methodology: {
    Volume:
      "Sum of the USD notional (filled size × fill price) of every Scallop Perp order fill in the period, read from Scallop's indexer.",
  },
};

export default adapter;
