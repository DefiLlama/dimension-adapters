import { SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { atlasRpc, mapPerpMarkets } from "../helpers/layerzero-atlas";

const fetch = async () => {
  // Read every perp market by id: a market closed to new orders leaves the default atlas.getTickers list
  // but can still hold positions.
  const tickers = await mapPerpMarkets((marketId) => atlasRpc("atlas.getTicker", { marketId }));

  // openInterestValue = open contracts x mark price in USDT, each contract counted once (one-sided):
  // a market whose only open position came from a single fill reports that fill's size, not twice it
  // (NVDAUSDT-PERP on 2026-12-04: one 6.936 fill at 06:36 UTC, openInterest 6.936)
  const openInterestAtEnd = tickers.reduce((sum: number, t: any) => sum + Number(t.openInterestValue), 0);

  return { openInterestAtEnd };
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.LAYERZERO_ZERO],
  runAtCurrTime: true, // the API only serves current open interest
  methodology: {
    OpenInterest: "Notional value of open perpetual contracts on LayerZero ATLAS at the mark price, each contract counted once.",
  },
};

export default adapter;
