import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { httpGet } from "../utils/fetchURL";

// Fill program E9LYviVWVu5wk7FedgVU4bEphgXYnDf1Q5FXWx1ER7HX, platform fee wallet 85ceP6DpgCvYaQjKHUtLcxtkxhXo88p3d1613du8W9M5
const API = "https://fill.run/api/defillama";

const LABELS = {
  AD_FEES: "Ad Booking Fees",
  AD_FEES_TO_FILL: "Ad Booking Fees To Fill",
  AD_FEES_TO_REFERRERS: "Ad Booking Fees To Referrers",
  COIN_FEES: "Coin Trading Fees",
  COIN_FEES_TO_FILL: "Coin Trading Fees To Fill",
  COIN_FEES_TO_CREATORS: "Coin Trading Fees To Creators",
  COIN_FEES_TO_POOL_HOST: "Coin Trading Fees To Pool Host",
};

type ClaimedCoinFees = Record<string, { gross: string; platform: string; creator: string; host: string }>;

const fetch = async (options: FetchOptions) => {
  const { labels, coins } = await httpGet(`${API}?start=${options.startTimestamp}&end=${options.endTimestamp}`);
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  for (const [mint, amount] of Object.entries<string>(labels.fees["Ad fees"] ?? {})) {
    dailyFees.add(mint, amount, LABELS.AD_FEES);
    dailyRevenue.add(mint, amount, LABELS.AD_FEES_TO_FILL);
  }
  for (const [mint, amount] of Object.entries<string>(labels.fees["Referral fees"] ?? {})) {
    dailyFees.add(mint, amount, LABELS.AD_FEES);
    dailySupplySideRevenue.add(mint, amount, LABELS.AD_FEES_TO_REFERRERS);
  }
  for (const [mint, { gross, platform, creator, host }] of Object.entries(coins.claimed as ClaimedCoinFees)) {
    dailyFees.add(mint, gross, LABELS.COIN_FEES);
    dailyRevenue.add(mint, platform, LABELS.COIN_FEES_TO_FILL);
    dailySupplySideRevenue.add(mint, creator, LABELS.COIN_FEES_TO_CREATORS);
    dailySupplySideRevenue.add(mint, host, LABELS.COIN_FEES_TO_POOL_HOST);
  }

  return { dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue.clone(), dailySupplySideRevenue };
};

const methodology = {
  Fees: "5% booking fee paid by advertisers on creator ad placements, plus the LP trading fee (default 2%) paid by traders in the pools of coins launched on Fill, counted when claimed.",
  Revenue: "Booking fee kept by Fill after referral payouts, plus Fill's 40% of claimed coin LP trading fees.",
  ProtocolRevenue: "Booking fee kept by Fill after referral payouts, plus Fill's 40% of claimed coin LP trading fees, all sent to the Fill platform wallet.",
  SupplySideRevenue: "Part of the booking fee paid to referrers, the coin creator's 40% of claimed LP trading fees and the pool host's 20%.",
};

const breakdownMethodology = {
  Fees: {
    [LABELS.AD_FEES]: "5% booking fee paid by advertisers on creator ad placements. The booking price paid to the creator is not counted.",
    [LABELS.COIN_FEES]: "LP trading fee paid by traders in the pools of coins launched on Fill, counted when claimed.",
  },
  Revenue: {
    [LABELS.AD_FEES_TO_FILL]: "Booking fee kept by Fill after referral payouts.",
    [LABELS.COIN_FEES_TO_FILL]: "Fill's 40% of claimed coin LP trading fees.",
  },
  ProtocolRevenue: {
    [LABELS.AD_FEES_TO_FILL]: "Booking fee kept by Fill after referral payouts.",
    [LABELS.COIN_FEES_TO_FILL]: "Fill's 40% of claimed coin LP trading fees.",
  },
  SupplySideRevenue: {
    [LABELS.AD_FEES_TO_REFERRERS]: "Part of the booking fee paid to referrers.",
    [LABELS.COIN_FEES_TO_CREATORS]: "Coin creator's 40% of claimed LP trading fees.",
    [LABELS.COIN_FEES_TO_POOL_HOST]: "Pool host's 20% of claimed LP trading fees.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.SOLANA],
  start: "2026-09-18",
  methodology,
  breakdownMethodology,
};

export default adapter;
