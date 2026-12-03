/**
 * DefiLlama DEX volume adapter for Fill (https://fill.run)
 *
 * Coin volume is Fill DLMM swap notional implied by the LP fee:
 *   volume = gross LP fee / pool fee rate
 * Default pool fee is 2%, so volume = gross fee / 0.02.
 * The series uses the same claim-day window as fees/fill.ts (fees land in the
 * ledger when claimed; the current day also includes still-unclaimed LP fees).
 *
 * Confirmed ad / campaign GMV is not included here. It is a marketplace total
 * on https://fill.run/api/defillama and is not DEX volume.
 *
 * Program: E9LYviVWVu5wk7FedgVU4bEphgXYnDf1Q5FXWx1ER7HX
 */

import axios from "axios";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

const ENDPOINT = "https://fill.run/api/defillama";
const LABEL_COIN_VOLUME = "Coin volume";

const methodology = {
  Volume:
    "DLMM swap notional on Fill launches, implied by the LP fee (gross fee / pool fee rate, default 2%). Claim-day timing, same source as fees/fill.ts. Ad booking GMV is excluded so marketplace volume is not counted as DEX volume.",
};

const breakdownMethodology = {
  Volume: {
    [LABEL_COIN_VOLUME]: "Fill launch DLMM notional implied by the pool LP fee. Not added on top of a second swap index.",
  },
};

const fetch = async (options: FetchOptions) => {
  const url = `${ENDPOINT}?start=${options.startTimestamp}&end=${options.endTimestamp}`;
  const res = await axios.get(url, { timeout: 60_000, validateStatus: () => true });
  if (res.status !== 200) throw new Error(`fill: defillama api ${res.status}`);
  const body = res.data;
  const volume = body?.labels?.volume;
  if (!volume || typeof volume !== "object" || Array.isArray(volume)) {
    throw new Error("fill: missing labels.volume");
  }
  const tokens = (volume as Record<string, unknown>)[LABEL_COIN_VOLUME];
  if (tokens == null) return { dailyVolume: options.createBalances() };
  if (typeof tokens !== "object" || Array.isArray(tokens)) {
    throw new Error("fill: malformed labels.volume");
  }
  const dailyVolume = options.createBalances();
  const piece = options.createBalances();
  let any = false;
  for (const [mint, amount] of Object.entries(tokens as Record<string, string>)) {
    if (!amount || amount === "0") continue;
    piece.add(mint, amount);
    any = true;
  }
  if (any) dailyVolume.addBalances(piece, LABEL_COIN_VOLUME);
  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  // LP fees are attributed on the claim day. The Fill endpoint is a daily
  // ledger and does not serve an hourly series. An hourly window would split
  // or repeat that claim-day notional.
  pullHourly: false,
  fetch,
  chains: [CHAIN.SOLANA],
  start: "2026-09-17",
  methodology,
  breakdownMethodology,
  // Coin volume is DLMM swap notional and can also appear on the DLMM host's DEX page.
  doublecounted: true,
};

export default adapter;
