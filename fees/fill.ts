/**
 * DefiLlama fees adapter for Fill (https://fill.run)
 *
 * Methodology:
 * - Ad fees are the 5% booking fee only. PLATFORM_FEE is what Fill keeps after
 *   referral cuts. REFERRAL is paid to referrers and is supply-side, not revenue.
 *   CREATOR_RELEASE is 95% of the booking price. That principal is not a fee
 *   and is not supply-side revenue.
 * - Coin fees are DLMM trading fees on Fill launches. Users pay the pool LP fee
 *   (default 2%). The DLMM host keeps 20%. The remaining 80% is split equally
 *   between the platform and the launch creator. Fees are the full LP fee.
 *   Revenue is the platform half of that 80%. Supply-side is the creator half
 *   plus the host 20%. Unclaimed LP fees are included only when the requested
 *   window contains the current time.
 *
 * dailyFees = dailyRevenue + dailySupplySideRevenue.
 *
 * Canonical JSON: https://fill.run/api/defillama
 * Program: E9LYviVWVu5wk7FedgVU4bEphgXYnDf1Q5FXWx1ER7HX
 */

import axios from "axios";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

const ENDPOINT = "https://fill.run/api/defillama";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

const LABEL_AD_FEES = "Ad fees";
const LABEL_COIN_FEES = "Coin fees";
const LABEL_CREATOR_FEES = "Creator fees";
const LABEL_REFERRAL_FEES = "Referral fees";
const LABEL_DLMM_HOST_FEES = "DLMM host fees";

type TokenMap = Record<string, string>;
type Labeled = Record<string, TokenMap>;

const methodology = {
  Fees: "The 5% ad booking fee (the part Fill keeps plus the part paid to referrers) plus the full DLMM LP fee on Fill launches (default 2%). Booking principal paid to creators is not a fee.",
  Revenue: "Fill earnings: SENT PLATFORM_FEE after referral cuts, plus the platform half of harvested DLMM LP fees. Referral payouts are not revenue.",
  ProtocolRevenue: "Same as revenue. Fill has no separate token-holder share.",
  SupplySideRevenue: "Referral payouts, the creator half of DLMM LP fees, and the DLMM host's 20% of the LP fee. Creator ad-booking principal is not included.",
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
    [LABEL_REFERRAL_FEES]: "SENT REFERRAL payouts paid to referrers out of the ad fee.",
    [LABEL_CREATOR_FEES]: "Creator half of DLMM LP fees, including campaign-vault recipients. Not the ad booking principal.",
    [LABEL_DLMM_HOST_FEES]: "DLMM host share, 20% of the LP fee. Not Fill revenue.",
  },
};

function isTokenMap(value: unknown): value is TokenMap {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.values(value).every((amount) => typeof amount === "string");
}

function requireLabeled(body: unknown, key: "fees" | "revenue" | "supplySideRevenue"): Labeled {
  const labels = (body as { labels?: unknown })?.labels;
  if (!labels || typeof labels !== "object" || Array.isArray(labels)) {
    throw new Error("fill: missing labels");
  }
  const map = (labels as Record<string, unknown>)[key];
  if (!map || typeof map !== "object" || Array.isArray(map)) {
    throw new Error(`fill: missing labels.${key}`);
  }
  const labeled: Labeled = {};
  for (const [label, tokens] of Object.entries(map)) {
    if (!isTokenMap(tokens)) throw new Error(`fill: malformed labels.${key}.${label}`);
    labeled[label] = tokens;
  }
  return labeled;
}

/** CREATOR_RELEASE is 95% of the booking price, reported as USDC on Creator fees. */
function withoutAdPrincipal(supply: Labeled, body: unknown): Labeled {
  const creator = supply[LABEL_CREATOR_FEES];
  const usdc = creator?.[USDC];
  if (!usdc || usdc === "0") return supply;
  const cents = (body as { usd?: { adCreatorCents?: unknown } })?.usd?.adCreatorCents;
  if (typeof cents !== "number" || !Number.isFinite(cents)) {
    throw new Error("fill: creator-fee USDC is present but adCreatorCents is missing");
  }
  const principal = BigInt(Math.trunc(cents)) * 10_000n;
  const left = BigInt(usdc) - principal;
  if (left < 0n) throw new Error("fill: ad principal exceeds creator-fee USDC");
  const nextTokens = { ...creator };
  if (left === 0n) delete nextTokens[USDC];
  else nextTokens[USDC] = left.toString();
  const next = { ...supply };
  if (Object.keys(nextTokens).length) next[LABEL_CREATOR_FEES] = nextTokens;
  else delete next[LABEL_CREATOR_FEES];
  return next;
}

function withReferrals(supply: Labeled, fees: Labeled): Labeled {
  if (supply[LABEL_REFERRAL_FEES] || !fees[LABEL_REFERRAL_FEES]) return supply;
  return { ...supply, [LABEL_REFERRAL_FEES]: fees[LABEL_REFERRAL_FEES] };
}

async function addLabeled(options: FetchOptions, target: ReturnType<FetchOptions["createBalances"]>, labeled: Labeled) {
  for (const [label, tokens] of Object.entries(labeled)) {
    const piece = options.createBalances();
    let any = false;
    for (const [mint, amount] of Object.entries(tokens)) {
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
  if (res.status !== 200 || !res.data || typeof res.data !== "object") {
    throw new Error(`fill: defillama api ${res.status}`);
  }
  const fees = requireLabeled(res.data, "fees");
  const revenue = requireLabeled(res.data, "revenue");
  const supply = withReferrals(withoutAdPrincipal(requireLabeled(res.data, "supplySideRevenue"), res.data), fees);
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  await addLabeled(options, dailyFees, fees);
  await addLabeled(options, dailyRevenue, revenue);
  await addLabeled(options, dailySupplySideRevenue, supply);
  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  };
};

const adapter: SimpleAdapter = {
  version: 2,
  // The Fill ledger is daily. Ad payouts and DLMM fee claims are booked on the
  // claim day, and the endpoint does not serve an hourly series. An hourly
  // window would split or repeat those claim-day amounts.
  pullHourly: false,
  fetch,
  chains: [CHAIN.SOLANA],
  start: "2026-09-17",
  methodology,
  breakdownMethodology,
};

export default adapter;
