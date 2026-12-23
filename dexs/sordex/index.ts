import { FetchOptions, FetchResultV2, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { httpGet } from "../../utils/fetchURL";

// SorDex — spot orderbook DEX on BNB Chain (BSC), USDT-quoted, non-custodial.
// Main site: https://sordex.io (v15 Safe mainnet contracts, exchange 0x00b22f9D45238D24015Bafc4034F73d7b916589F).
// Data is served from our public read-only endpoint (no auth):
//   GET https://sordex.io/api/public/defillama/day?ts=<unix seconds>
//   -> { dailyVolume, dailyFees, trades, ... }
//   ts is normalized to the UTC day it falls in; returns that day's notional
//   volume / fees (USDT-denominated) over all trades on listed pairs.
const DAY_URL = "https://sordex.io/api/public/defillama/day";

const methodology = {
  Volume: "Notional value of all spot trades on SorDex (sum of quote cost over locked-order and signed-quote fills on listed pairs, USDT-denominated), sourced from on-chain Trade events indexed by the exchange backend.",
  Fees: "Total trading fees paid by users (taker and maker fees, USDT-denominated) on all spot fills on listed pairs. Fees are split on-chain by the FeeVault: platform 50%, trading rebates 40%, safety fund 10%.",
};

async function fetch(options: FetchOptions): Promise<FetchResultV2> {
  const d: any = await httpGet(`${DAY_URL}?ts=${options.startOfDay}`);
  return {
    dailyVolume: d.dailyVolume ?? 0,
    dailyFees: d.dailyFees ?? 0,
  };
}

const adapter: SimpleAdapter = {
  // v1: the endpoint only returns daily aggregates (one UTC day per request).
  version: 1,
  fetch,
  chains: [CHAIN.BSC],
  start: '2026-11-25', // v15 Safe mainnet deployment (sordex.io)
  methodology,
  // Fees are split on-chain by the FeeVault (platform / rebate / safety slots), so the
  // endpoint cannot attribute dailyFees to revenue vs supply side yet.
  skipBreakdownValidation: true,
};

export default adapter;
