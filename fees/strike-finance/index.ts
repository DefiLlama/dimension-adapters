import { Adapter, FetchOptions } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import fetchURL from "../../utils/fetchURL";

const api = "https://api.strikefinance.org";
const tradingFees = "Trading Fees";
const stakingDistributions = "STRIKE Staking Distributions";

// Preserve the historical Cardano leg; the V2 daily ledger starts on 2026-03-20.
async function fetchV1(options: FetchOptions) {
  const data = await fetchURL(
    `https://app.strikefinance.org/api/analytics/fees?from=${options.startTimestamp}&to=${options.endTimestamp}`,
  );
  const dailyFees = options.createBalances();
  dailyFees.addUSDValue(data.totalFees, tradingFees);
  return { dailyFees, dailyRevenue: dailyFees, dailyHoldersRevenue: dailyFees };
}

interface FeeDay {
  day: string;
  gross_fees_usd: string;
  maker_rebates_usd: string;
  referral_rewards_earned_usd: string;
  crate_sweeps_usd: string;
  fees_after_booked_incentives_usd: string;
}

interface Distribution {
  status: string;
  period_end: string;
  total_rewards: string;
}

function usd(value: string) {
  if (typeof value !== "string" || !value.trim() || !Number.isFinite(Number(value)))
    throw new Error(`Invalid Strike USD amount: ${value}`);
  return Number(value);
}

async function holdersRevenue(options: FetchOptions) {
  const payouts = options.createBalances();
  const limit = 100;
  // The API orders newest period_end first. Stop once we're past the requested day.
  for (let offset = 0; ; offset += limit) {
    const { distributions }: { distributions: Distribution[] } = await fetchURL(
      `${api}/v2/liquid-staking/distributions?limit=${limit}&offset=${offset}`,
    );
    for (const payment of distributions) {
      const day = new Date(payment.period_end).toISOString().slice(0, 10);
      if (day < options.dateString) return payouts;
      if (day === options.dateString && payment.status === "completed")
        payouts.addUSDValue(usd(payment.total_rewards), stakingDistributions);
    }
    if (distributions.length < limit) return payouts;
  }
}

async function fetchV2(options: FetchOptions) {
  const { daily }: { daily: FeeDay[] } = await fetchURL(`${api}/stat/v1/dashboard/revenue-breakdown`);
  const row = daily.find(({ day }) => day === options.dateString);
  if (!row) throw new Error(`Missing Strike fee ledger for ${options.dateString}`);

  const dailyFees = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const dailyRevenue = options.createBalances();
  dailyFees.addUSDValue(usd(row.gross_fees_usd), tradingFees);
  dailySupplySideRevenue.addUSDValue(usd(row.maker_rebates_usd), "Maker Rebates");
  dailySupplySideRevenue.addUSDValue(usd(row.referral_rewards_earned_usd), "Referral Rewards");
  dailySupplySideRevenue.addUSDValue(usd(row.crate_sweeps_usd), "Crate Funding");
  dailyRevenue.addUSDValue(usd(row.fees_after_booked_incentives_usd), "Net Trading Fees");
  return { dailyFees, dailySupplySideRevenue, dailyRevenue, dailyHoldersRevenue: await holdersRevenue(options) };
}

const adapter: Adapter = {
  // Strike's historical V2 fee breakdown is available in UTC calendar days.
  version: 1,
  adapter: {
    [CHAIN.CARDANO]: { fetch: fetchV1, start: "2025-05-16", deadFrom: "2026-03-20" },
    [CHAIN.OFF_CHAIN]: { fetch: fetchV2, start: "2026-03-20" },
  },
  // Crate funding is booked on the sweep date and can include earlier fees.
  allowNegativeValue: true,
  methodology: {
    Fees: "V2 gross positive trading commissions paid by traders. The historical Cardano series uses the legacy reported fees.",
    Revenue: "V2 trading fees after maker rebates, earned direct and tier-2 referrals, and booked crate funding. Cardano retains the legacy fee-address revenue series.",
    SupplySideRevenue: "V2 fees returned to makers, referrers and trader reward crates.",
    HoldersRevenue: "Completed STRIKE staking rewards paid from the V2 commission account on the UTC epoch-end date. Manual off-engine payments are excluded. Historical Cardano figures follow the legacy staking-fee series.",
  },
  breakdownMethodology: {
    Fees: { [tradingFees]: "Trading commissions before V2 rebates and incentives." },
    Revenue: {
      [tradingFees]: "Legacy Cardano trading fee revenue.",
      "Net Trading Fees": "V2 gross commissions less maker rebates, referral rewards and crate sweeps.",
    },
    SupplySideRevenue: {
      "Maker Rebates": "Rebates credited to makers.",
      "Referral Rewards": "Direct and tier-2 rewards earned in the daily referral ledger.",
      "Crate Funding": "Trading fees booked into crate pools on the UTC sweep date.",
    },
    HoldersRevenue: {
      [tradingFees]: "Legacy Cardano staking-fee series.",
      [stakingDistributions]: "Completed rewards funded by the V2 commission account for the epoch.",
    },
  },
};

export default adapter;
