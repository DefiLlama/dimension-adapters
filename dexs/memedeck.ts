/**
 * MemeDeck bonding volume adapter for DefiLlama dimension-adapters.
 *
 * Copy to: dimension-adapters/dexs/memedeck.ts
 *          (or dexs/memedeck/index.ts — match upstream folder convention)
 *
 * Volume = quote-asset side (XRP/XLM) of FINAL bonding-curve trades.
 */
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import fetchURL from "../utils/fetchURL";

const XRPL_VOLUME_URL = "https://xrp.memedeck.fun/api/defillama/volume";
const STELLAR_VOLUME_URL = "https://xlm.memedeck.fun/api/defillama/volume";

type VolumeResponse = {
  volumeNative?: string | number;
  asset?: string;
  error?: string;
};

async function fetchChainVolume(
  baseUrl: string,
  cgToken: string,
  options: FetchOptions
) {
  const { startTimestamp, endTimestamp } = options;
  const url = `${baseUrl}?startTimestamp=${startTimestamp}&endTimestamp=${endTimestamp}`;
  const data = (await fetchURL(url)) as VolumeResponse;
  if (data?.error) throw new Error(data.error);

  const amount = Number(data.volumeNative ?? 0);
  const dailyVolume = options.createBalances();
  if (Number.isFinite(amount) && amount > 0) {
    dailyVolume.addCGToken(cgToken, amount);
  }
  return { dailyVolume };
}

const fetchXrpl = async (options: FetchOptions) =>
  fetchChainVolume(XRPL_VOLUME_URL, "ripple", options);

const fetchStellar = async (options: FetchOptions) =>
  fetchChainVolume(STELLAR_VOLUME_URL, "stellar", options);

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  adapter: {
    [CHAIN.RIPPLE]: {
      fetch: fetchXrpl,
      start: "2025-01-01",
    },
    [CHAIN.STELLAR]: {
      fetch: fetchStellar,
      start: "2025-01-01",
    },
  },
  methodology: {
    Volume:
      "Quote-asset side (XRP/XLM) of every FINAL trade on MemeDeck bonding curves. Graduated DEX volume is excluded to avoid double-counting XRPL DEX / Stellar DEX.",
  },
};

export default adapter;
