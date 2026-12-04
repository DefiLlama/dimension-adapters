import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { httpPost } from "../utils/fetchURL";
import { sleep } from "../utils/utils";

// Public market data API, no key: https://docs.atlas.layerzero.network/api/market-data
const API = "https://api.atlas.layerzero.network/market/rpc";

// ATLAS is a zone of LayerZero's Zero chain: matching, margin and positions live in the zone and settle on Zero.
// Collateral enters through the Zero EVM Zone (chain id 33002, rpc https://public.evm.zero.layerzero.network):
//   USDT            0x779ded0c9e1022225f8e0630b35a9b54be713736
//   USDT OFT        0x9151434b16b9763660705744891fa906f660ecc5
//   zone composer   0x1dc5d76ff5e53004a9e9e4cc2b74e45e8929c5eb (receives the minted USDT and forwards it to the ATLAS zone)
//   sample deposit  0xe328a23002ffd0774886cb1dc32d9823f5d3259cac1d3e5074787e5336034977

// Reads are limited per IP (https://docs.atlas.layerzero.network/api/rate-limits): a 429 carries the wait in
// error.data.retryAfterMs, and the edge in front of it drops the connection during bursts such as a refill.
// Pace every call and retry a failed one after the wait.
const PACE_MS = 250;
const rpc = async (method: string, params: any = {}): Promise<any> => {
  for (let attempt = 0; ; attempt++) {
    await sleep(PACE_MS);
    let response: any;
    try {
      response = await httpPost(API, { jsonrpc: "2.0", id: 1, method, params });
    } catch (e: any) {
      if (attempt >= 5) throw e;
      await sleep(e.axiosError?.data?.retryAfterMs ?? 5000);
      continue;
    }
    if (response.error) throw new Error(`${method}: ${JSON.stringify(response.error)}`);
    return response.result;
  }
};

const fetch = async (options: FetchOptions) => {
  const from = options.startTimestamp * 1000; // inclusive
  const end = options.endTimestamp * 1000; // exclusive
  const markets = (await rpc("atlas.getSymbols")).filter((m: any) => m.kind === "perp");

  let dailyVolume = 0;
  for (const { marketId } of markets) {
    // Pages come newest first and can be shorter than `limit`, so page back until one comes back empty.
    for (let to = end; to > from;) {
      const candles = await rpc("atlas.getCandles", { marketId, interval: "1m", from, to, limit: 1000 });
      if (!candles.length) break;
      // Candles are built from public trades (each fill once) and only carry base volume `v`:
      // base volume x the candle's average price, per minute, lands within 0.01% of the API's own 24h quote volume.
      for (const c of candles) dailyVolume += Number(c.v) * (Number(c.o) + Number(c.h) + Number(c.l) + Number(c.c)) / 4;
      to = candles[0].t;
    }
  }

  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.LAYERZERO_ZERO],
  start: "2026-11-29",
  methodology: {
    Volume: "Notional value of perpetual trades matched on the LayerZero ATLAS order book, each trade counted once. Excludes spot markets.",
  },
};

export default adapter;
