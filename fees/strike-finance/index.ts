import { Adapter, FetchOptions } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import fetchURL from "../../utils/fetchURL";

const TRADING_FEES = "Trading Fees";
const FEES_TO_STAKERS = "Trading Fees To STRIKE Stakers";

async function fetchV1(options: FetchOptions) {
  const data = await fetchURL(
    `https://app.strikefinance.org/api/analytics/fees?from=${options.startTimestamp}&to=${options.endTimestamp}`,
  );
  const dailyFees = options.createBalances();
  dailyFees.addUSDValue(data.totalFees, TRADING_FEES);
  return { dailyFees, dailyRevenue: dailyFees, dailyHoldersRevenue: dailyFees };
}

async function fetchV2(options: FetchOptions) {
  // The fee ledger refreshes roughly hourly (observed ~50 min), so a day is read only from 02:00 UTC the next day.
  if (Date.now() < (options.endTimestamp + 2 * 3600) * 1000)
    throw new Error(`Strike fee ledger for ${options.dateString} is not final yet`);

  const { daily } = await fetchURL("https://api.strikefinance.org/stat/v1/dashboard/revenue-breakdown");
  const row = daily.find((r: any) => r.day === options.dateString);
  if (!row) throw new Error(`Missing Strike fee ledger for ${options.dateString}`);

  const dailyFees = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const dailyRevenue = options.createBalances();
  dailyFees.addUSDValue(Number(row.gross_fees_usd), TRADING_FEES);
  dailySupplySideRevenue.addUSDValue(Number(row.maker_rebates_usd), "Maker Rebates");
  dailySupplySideRevenue.addUSDValue(Number(row.referral_rewards_earned_usd), "Referral Rewards");
  dailySupplySideRevenue.addUSDValue(Number(row.crate_sweeps_usd), "Crate Funding");
  dailyRevenue.addUSDValue(Number(row.fees_after_booked_incentives_usd), FEES_TO_STAKERS);
  return { dailyFees, dailySupplySideRevenue, dailyRevenue, dailyHoldersRevenue: dailyRevenue };
}

const adapter: Adapter = {
  // The V2 fee ledger is published per UTC day only.
  version: 1,
  adapter: {
    // V2 (from 2026-03-20) matches orders on the off-chain Strike node; Cardano only holds the deposit lockers.
    [CHAIN.CARDANO]: { fetch: fetchV1, start: "2025-05-16", deadFrom: "2026-03-20" },
    [CHAIN.OFF_CHAIN]: { fetch: fetchV2, start: "2026-03-20" },
  },
  // Crate funding is booked on the sweep date and can include fees from earlier days.
  allowNegativeValue: true,
  methodology: {
    Fees: "Trading fees paid by traders, before maker rebates, referral rewards and crate rewards.",
    Revenue: "Trading fees kept by Strike after maker rebates, referral rewards and crate rewards. On the V1 Cardano pool (until 2026-03-20) all trading fees were revenue.",
    SupplySideRevenue: "Trading fees paid back to makers as rebates, to referrers as referral rewards, and to traders through daily crates.",
    HoldersRevenue: "All trading fees kept by Strike after maker rebates, referral rewards and crate rewards, distributed to STRIKE stakers about every 15 days. On the V1 Cardano pool (until 2026-03-20) all trading fees went to STRIKE stakers.",
  },
  breakdownMethodology: {
    Fees: {
      [TRADING_FEES]: "Taker fees and positive maker fees paid by traders.",
    },
    Revenue: {
      [TRADING_FEES]: "Trading fees on the V1 Cardano pool, all kept by the protocol.",
      [FEES_TO_STAKERS]: "Trading fees left after maker rebates, referral rewards and crate rewards.",
    },
    SupplySideRevenue: {
      "Maker Rebates": "Rebates paid to makers on eligible maker fills.",
      "Referral Rewards": "Direct and tier-2 referral rewards earned by referrers.",
      "Crate Funding": "Share of trading fees swept into the daily crate reward pools for traders.",
    },
    HoldersRevenue: {
      [TRADING_FEES]: "Trading fees on the V1 Cardano pool, distributed to STRIKE stakers.",
      [FEES_TO_STAKERS]: "Trading fees left after maker rebates, referral rewards and crate rewards, distributed to STRIKE stakers.",
    },
  },
};

export default adapter;
