import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import fetchURL from "../utils/fetchURL";

const chainConfig: Record<string, { url: string; cgToken: string; start: string }> = {
  [CHAIN.RIPPLE]: { url: "https://xrp.memedeck.fun/api/defillama/volume", cgToken: "ripple", start: "2026-10-05" },
  [CHAIN.STELLAR]: { url: "https://xlm.memedeck.fun/api/defillama/volume", cgToken: "stellar", start: "2026-10-04" },
};

const fetch = async (options: FetchOptions) => {
  const { url, cgToken } = chainConfig[options.chain];
  const data = await fetchURL(`${url}?startTimestamp=${options.startTimestamp}&endTimestamp=${options.endTimestamp}`);
  if (data.error) throw new Error(data.error);
  if (data.volumeNative == null) throw new Error(`MemeDeck ${options.chain}: volumeNative missing`);

  const dailyVolume = options.createBalances();
  dailyVolume.addCGToken(cgToken, Number(data.volumeNative));
  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  methodology: {
    Volume:
      "Quote-asset side (XRP/XLM) of every FINAL trade on MemeDeck bonding curves. Graduated DEX volume is excluded to avoid double-counting XRPL DEX / Stellar DEX.",
  },
};

export default adapter;
