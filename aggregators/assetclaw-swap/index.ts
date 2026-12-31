import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import fetchURL from "../../utils/fetchURL";

// Hourly USD totals per route, [start, end) on whole UTC hours. Fees go to the AssetClaw treasury 0x8029F31cCfEEAE24c0BA3338b0B4A63519fba146 on Asset Chain.
const API = "https://assetclaw-backend.onrender.com/api/stats/daily";
const ASSET_CHAIN_ID = "42420";

const ROUTES = ["bot", "agent"];
const TRADING_FEES = "Trading Fees";
const TRADING_FEES_TO_TREASURY = "Trading Fees To Treasury";

const toHour = (t: number) => Math.ceil(t / 3600) * 3600;

const fetch = async (options: FetchOptions) => {
  const r: any = await fetchURL(`${API}?start=${toHour(options.startTimestamp)}&end=${toHour(options.endTimestamp)}`);
  if (r?.success !== true) throw new Error("AssetClaw API: bad response");

  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  for (const route of ROUTES) {
    const data = r.routes?.[route];
    if (!data) throw new Error(`AssetClaw API: no ${route} route in response`);
    const volume = Number(data.byChain[ASSET_CHAIN_ID] ?? 0);
    const fees = Number(data.feesUsd);
    if (!Number.isFinite(volume) || !Number.isFinite(fees)) throw new Error(`AssetClaw API: bad ${route} totals`);
    dailyVolume.addUSDValue(volume);
    dailyFees.addUSDValue(fees, TRADING_FEES);
  }

  return {
    dailyVolume,
    dailyFees,
    dailyRevenue: dailyFees.clone(1, TRADING_FEES_TO_TREASURY),
    dailyProtocolRevenue: dailyFees.clone(1, TRADING_FEES_TO_TREASURY),
  };
};

const methodology = {
  Volume: "USD value of swaps made through AssetClaw's Trading Agent (a Telegram bot) and its AI-agent swap API on Asset Chain.",
  Fees: "AssetClaw's fee on those swaps: 1% of the trade, or 0.5% for Genesis 625 NFT holders.",
  Revenue: "All of AssetClaw's swap fee, kept by the AssetClaw treasury.",
  ProtocolRevenue: "All of AssetClaw's swap fee, sent to the AssetClaw treasury.",
};

const breakdownMethodology = {
  Fees: {
    [TRADING_FEES]: "AssetClaw's fee on bot and AI-agent swaps: 1% of the trade, or 0.5% for Genesis 625 NFT holders.",
  },
  Revenue: {
    [TRADING_FEES_TO_TREASURY]: "All of AssetClaw's swap fee, kept by the AssetClaw treasury.",
  },
  ProtocolRevenue: {
    [TRADING_FEES_TO_TREASURY]: "All of AssetClaw's swap fee, sent to the AssetClaw treasury.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ASSETCHAIN],
  start: "2026-11-09",
  methodology,
  breakdownMethodology,
};

export default adapter;
