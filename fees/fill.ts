/**
 * DefiLlama fees adapter for Fill (https://fill.run)
 *
 * Methodology:
 * - Ad fees: SENT payout ledger. PLATFORM_FEE is what Fill keeps after referral
 *   cuts. REFERRAL is paid out to referrers and is not protocol revenue.
 *   CREATOR_RELEASE is supply-side (homepage "Creators paid"), priced at each
 *   booking's own FX and reported as USDC units.
 * - Coin fees: DLMM trading fees on Fill launches. Users pay the pool LP fee
 *   (default 2%). The DLMM host keeps 20%. The remaining 80% is split equally
 *   between the platform and the launch creator (a campaign vault recipient
 *   stays supply-side). Fees are the full LP fee. Revenue is the platform half
 *   of that 80%. Unclaimed LP fees are included only when the requested window
 *   contains the current time.
 *
 * Canonical JSON: https://fill.run/api/defillama
 * Program: E9LYviVWVu5wk7FedgVU4bEphgXYnDf1Q5FXWx1ER7HX
 */

import axios from "axios";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

const ENDPOINT = "https://fill.run/api/defillama";

const LABEL_AD_FEES = "Ad fees";
const LABEL_COIN_FEES = "Coin fees";
const LABEL_CREATOR_FEES = "Creator fees";
const LABEL_REFERRAL_FEES = "Referral fees";
const LABEL_DLMM_HOST_FEES = "DLMM host fees";

type TokenMap = Record<string, string>;
type Labeled = Record<string, TokenMap>;

const methodology = {
  Fees: "Ad protocol fee retained plus referral fees paid out, plus the full DLMM LP fee on Fill launches (default 2%).",
  Revenue: "Fill earnings: SENT PLATFORM_FEE after referral cuts, plus the platform half of harvested DLMM LP fees. Referral payouts are not revenue.",
  ProtocolRevenue: "Same as revenue. Fill has no separate token-holder share.",
  SupplySideRevenue: "Creator ad payouts (CREATOR_RELEASE) plus the creator half of DLMM LP fees, plus the DLMM host's 20% of the LP fee.",
};

const breakdownMethodology = {
  Fees: {
    [LABEL_AD_FEES]: "Protocol-retained ad fee (SENT PLATFORM_FEE) on creator offers and campaigns.",
    [LABEL_REFERRAL_FEES]: "SENT REFERRAL payouts. Paid out of the ad fee to referrers, not retained.",
    [LABEL_COIN_FEES]: "Full DLMM LP fee on Fill launches, including the host share and both halves of the harvested 80%.",
  },
  Revenue: {
    [LABEL_AD_FEES]: "Ad fee Fill keeps after referral cuts.",
    [LABEL_COIN_FEES]: "Platform half of harvested DLMM LP fees.",
  },
  ProtocolRevenue: {
    [LABEL_AD_FEES]: "Ad fee Fill keeps after referral cuts.",
    [LABEL_COIN_FEES]: "Platform half of harvested DLMM LP fees.",
  },
  SupplySideRevenue: {
    [LABEL_CREATOR_FEES]: "Creator ad payouts plus the creator half of DLMM LP fees (including campaign-vault recipients).",
    [LABEL_DLMM_HOST_FEES]: "DLMM host share, 20% of the LP fee. Not Fill revenue.",
  },
};

async function addLabeled(options: FetchOptions, target: ReturnType<FetchOptions["createBalances"]>, labeled?: Labeled) {
  for (const [label, tokens] of Object.entries(labeled || {})) {
    const piece = options.createBalances();
    let any = false;
    for (const [mint, amount] of Object.entries(tokens || {})) {
      if (!amount || amount === "0") continue;
      piece.add(mint, amount);
      any = true;
    }
    if (any) target.addBalances(piece, label);
  }
}

const fetch = async (options: FetchOptions) => {
  const url = `${ENDPOINT}?start=${options.startTimestamp}&end=${options.endTimestamp}`;
  const res = await axios.get(url, { timeout: 60_000, validateStatus: () => true });
  if (res.status !== 200) throw new Error(`fill: defillama api ${res.status}`);
  const body = res.data;
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  await addLabeled(options, dailyFees, body?.labels?.fees);
  await addLabeled(options, dailyRevenue, body?.labels?.revenue);
  await addLabeled(options, dailySupplySideRevenue, body?.labels?.supplySideRevenue);
  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: false,
  fetch,
  adapter: {
    [CHAIN.SOLANA]: { start: "2026-09-17" },
  },
  methodology,
  breakdownMethodology,
};

export default adapter;
