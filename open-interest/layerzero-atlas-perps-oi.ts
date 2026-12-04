import { SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { httpPost } from "../utils/fetchURL";

// Public market data API, no key: https://docs.atlas.layerzero.network/api/market-data
const API = "https://api.atlas.layerzero.network/market/rpc";

const fetch = async () => {
  const { result, error } = await httpPost(API, { jsonrpc: "2.0", id: 1, method: "atlas.getTickers", params: {} });
  if (error) throw new Error(`atlas.getTickers: ${JSON.stringify(error)}`);

  const perps = result.filter((t: any) => t.symbol.endsWith("-PERP"));
  if (!perps.length) throw new Error("atlas.getTickers returned no perp markets");

  // openInterestValue = open contracts x mark price in USDT, each contract counted once (one-sided):
  // a market whose only open position came from a single fill reports that fill's size, not twice it
  // (NVDAUSDT-PERP on 2026-12-04: one 6.936 fill at 06:36 UTC, openInterest 6.936)
  const openInterestAtEnd = perps.reduce((sum: number, t: any) => sum + Number(t.openInterestValue), 0);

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
