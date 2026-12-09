import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import fetchURL from "../../utils/fetchURL";

const API = "https://api.arcus.xyz/v1/stats/perp/fees/daily";

const MAKER_REBATES = "Maker Rebates";
const REFERRAL_FEES = "Referral Fees";
const LIQUIDATION_FEES_TO_INSURANCE_FUND = "Liquidation Fees To Insurance Fund";

const fetch = async (options: FetchOptions) => {
  const { rows } = await fetchURL(`${API}?from=${options.dateString}&to=${options.dateString}`);
  const row = rows?.find((r: any) => r.date === options.dateString);
  if (!row) throw new Error(`No Arcus perp fee data for ${options.dateString}`);

  const feesGross = Number(row.feesGross);
  const makerRebates = Number(row.makerRebates);
  const referralPayouts = Number(row.referralPayouts);
  if (row.protocolTradingNet == null) throw new Error(`No Arcus protocolTradingNet for ${options.dateString}`);
  const protocolTradingNet = Number(row.protocolTradingNet);

  const dailyFees = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const dailyRevenue = options.createBalances();

  // Liquidation fees inside feesGross go to the insurance fund, so the API leaves them out of protocolTradingNet.
  const liquidationFees = feesGross - makerRebates - protocolTradingNet;

  dailyFees.addUSDValue(feesGross - liquidationFees, METRIC.TRADING_FEES);
  dailyFees.addUSDValue(liquidationFees, METRIC.LIQUIDATION_FEES);
  dailySupplySideRevenue.addUSDValue(makerRebates, MAKER_REBATES);
  dailySupplySideRevenue.addUSDValue(referralPayouts, REFERRAL_FEES);
  dailySupplySideRevenue.addUSDValue(liquidationFees, LIQUIDATION_FEES_TO_INSURANCE_FUND);
  // Matches the API's own `revenue` field: protocolTradingNet - referralPayouts.
  dailyRevenue.addUSDValue(protocolTradingNet - referralPayouts, METRIC.TRADING_FEES);

  return {
    dailyFees,
    dailyUserFees: dailyFees,
    dailySupplySideRevenue,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
  };
};

const methodology = {
  Fees: "Gross taker, maker and liquidation fees paid by traders on Arcus perpetual markets.",
  UserFees: "Gross trading and liquidation fees paid by traders.",
  SupplySideRevenue: "Maker rebates paid back to liquidity providers, payouts to referral partners and liquidation fees paid to the insurance fund.",
  Revenue: "Trading fees kept by Arcus after maker rebates and referral payouts; liquidation fees go to the insurance fund and are excluded.",
  ProtocolRevenue: "All retained trading fees go to the protocol treasury; Arcus has no token distribution.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.TRADING_FEES]: "Taker and maker fees charged on every fill, excluding the liquidation fee.",
    [METRIC.LIQUIDATION_FEES]: "Liquidation fees charged on top of the taker fee on liquidation fills.",
  },
  UserFees: {
    [METRIC.TRADING_FEES]: "Taker and maker fees charged on every fill, excluding the liquidation fee.",
    [METRIC.LIQUIDATION_FEES]: "Liquidation fees charged on top of the taker fee on liquidation fills.",
  },
  SupplySideRevenue: {
    [MAKER_REBATES]: "Portion of trading fees rebated to makers for providing liquidity.",
    [REFERRAL_FEES]: "Portion of trading fees paid out to referral partners.",
    [LIQUIDATION_FEES_TO_INSURANCE_FUND]: "Liquidation fees charged on liquidation fills, paid to the Arcus insurance fund.",
  },
  Revenue: {
    [METRIC.TRADING_FEES]: "Trading fees retained by Arcus after maker rebates, referral payouts and liquidation fees paid to the insurance fund.",
  },
  ProtocolRevenue: {
    [METRIC.TRADING_FEES]: "Retained trading fees accruing to the Arcus treasury.",
  },
};

// version 1: the stats API only exposes UTC-daily buckets.
const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.ROBINHOOD],
  start: "2026-07-01",
  methodology,
  breakdownMethodology,
};

export default adapter;
