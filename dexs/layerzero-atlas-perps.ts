import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { atlasRpc, mapPerpMarkets } from "../helpers/layerzero-atlas";

// ATLAS is a zone of LayerZero's Zero chain: matching, margin and positions live in the zone and settle on Zero.
// Collateral enters through the Zero EVM Zone (chain id 33002, rpc https://public.evm.zero.layerzero.network):
//   USDT            0x779ded0c9e1022225f8e0630b35a9b54be713736
//   USDT OFT        0x9151434b16b9763660705744891fa906f660ecc5
//   zone composer   0x1dc5d76ff5e53004a9e9e4cc2b74e45e8929c5eb (receives the minted USDT and forwards it to the ATLAS zone)
//   sample deposit  0xe328a23002ffd0774886cb1dc32d9823f5d3259cac1d3e5074787e5336034977

const fetch = async (options: FetchOptions) => {
  const from = options.startTimestamp * 1000; // inclusive
  const end = options.endTimestamp * 1000; // exclusive

  const volumes = await mapPerpMarkets(async (marketId) => {
    let volume = 0;
    // Pages come newest first and can be shorter than `limit`, so page back until one comes back empty.
    for (let to = end; to > from;) {
      const candles = await atlasRpc("atlas.getCandles", { marketId, interval: "1m", from, to, limit: 1000 });
      if (!candles.length) break;
      // Candles are built from public trades (each fill once) and carry base volume `v` but no quote volume, and the
      // trade feed only retains the latest 10,000 trades per market, so per-trade notional is not available for history.
      // Base volume x the candle's average price, per minute, vs the API's own 24h quote volume (2026-12-04):
      // -0.008% across all perp markets, -0.07% on the worst one.
      // Liquidation fills are matched on the book like any other order and cannot be split out of candles
      // (0.3% of the notional of the trades retained on 2026-12-04).
      for (const c of candles) volume += Number(c.v) * (Number(c.o) + Number(c.h) + Number(c.l) + Number(c.c)) / 4;
      to = candles[0].t;
    }
    return volume;
  });

  return { dailyVolume: volumes.reduce((sum, volume) => sum + volume, 0) };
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
