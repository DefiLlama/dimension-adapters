// AssetClaw (https://assetclaw.xyz) — trading on Asset Chain.
//
// The AssetClaw Trading Agent (Telegram bot @assetclawbot) and the AssetClaw AI
// agent API route user swaps through Asset Chain's DEX and charge AssetClaw's own
// fee (1% of the trade, 0.5% for Genesis 625 NFT holders). AssetClaw does not
// provide the liquidity — it routes the trade and takes an integrator fee — so
// this is DEX-aggregator volume, with that fee as AssetClaw's revenue.
//
//   bot   - the Telegram Trading Agent.
//   agent - the non-custodial AI-agent swap API; its fee is proven on-chain by
//           the fee paid to the AssetClaw treasury in the same trade.
//
// Volume and fees come from AssetClaw's API (whole UTC hours, max 48h/window):
//   GET https://assetclaw-backend.onrender.com/api/stats/daily?start=<unix>&end=<unix>
// Each swap is checked on-chain by the backend (tx succeeded, value moved),
// deduplicated and priced, then kept as hourly totals. The bridge routes are a
// separate listing (bridge-aggregators/assetclaw); they are not read here.

import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import fetchURL from "../../utils/fetchURL";

const API = "https://assetclaw-backend.onrender.com/api/stats/daily";

// API route key -> volume/fee breakdown label.
const ROUTES: Record<string, string> = {
  bot: "Trading Agent (Telegram bot)",
  agent: "AI agent swaps",
};
const FEES_LABEL = "Trading Fees";

const START = "2026-11-09"; // public launch day

const HOUR = 3600;
const hourFloor = (t: number) => Math.floor(t / HOUR) * HOUR;

const fetch = async (options: FetchOptions) => {
  // Whole UTC hours, as the API requires (pullHourly windows already are).
  const s = hourFloor(options.startTimestamp);
  const e = Math.max(hourFloor(options.endTimestamp), s + HOUR);
  const r: any = await fetchURL(`${API}?start=${s}&end=${e}`);
  if (!r || r.success !== true || !r.routes) throw new Error("AssetClaw API: bad response");
  for (const route of Object.keys(ROUTES))
    if (!r.routes[route]) throw new Error(`AssetClaw API: no ${route} route in response`);

  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  for (const [route, label] of Object.entries(ROUTES)) {
    const vol = Number(r.routes[route].volumeUsd ?? 0);
    const fee = Number(r.routes[route].feesUsd ?? 0);
    if (!Number.isFinite(vol) || !Number.isFinite(fee)) throw new Error(`AssetClaw API: bad ${route} totals`);
    if (vol > 0) dailyVolume.addUSDValue(vol, label);
    if (fee > 0) dailyFees.addUSDValue(fee, FEES_LABEL);
  }
  return { dailyVolume, dailyFees, dailyRevenue: dailyFees, dailyProtocolRevenue: dailyFees };
};

const methodology = {
  Volume: "USD value of swaps routed through AssetClaw's Trading Agent (Telegram bot) and AI-agent swap API on Asset Chain, from AssetClaw's API, where each swap is checked on-chain by its transaction before it counts.",
  Fees: "AssetClaw's integrator fee on those swaps: 1% of the trade, 0.5% for Genesis 625 NFT holders. The agent-route fee is proven on-chain by the fee paid to the AssetClaw treasury.",
  Revenue: "All of AssetClaw's trading fee is kept by the AssetClaw treasury, so revenue equals fees.",
  ProtocolRevenue: "All of AssetClaw's trading fee is sent to the AssetClaw treasury, so protocol revenue equals fees.",
};

const breakdownMethodology = {
  Volume: {
    [ROUTES.bot]: "Swaps routed through the AssetClaw Trading Agent (Telegram bot @assetclawbot) on Asset Chain.",
    [ROUTES.agent]: "Swaps routed through the AssetClaw non-custodial AI-agent swap API on Asset Chain.",
  },
  Fees: {
    [FEES_LABEL]: "AssetClaw's integrator fee on bot and AI-agent swaps (1%, 0.5% for Genesis 625 holders).",
  },
  Revenue: {
    [FEES_LABEL]: "AssetClaw's trading fee, all kept by the AssetClaw treasury.",
  },
  ProtocolRevenue: {
    [FEES_LABEL]: "AssetClaw's trading fee, all sent to the AssetClaw treasury.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  methodology,
  breakdownMethodology,
  fetch,
  chains: [CHAIN.ASSETCHAIN],
  start: START,
};

export default adapter;
