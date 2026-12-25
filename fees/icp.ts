import PromisePool from "@supercharge/promise-pool";
import { FetchOptions, ProtocolType, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { httpGet } from "../utils/fetchURL";

const API = "https://ic-api.internetcomputer.org/api/v3"
const ONE_HOUR_IN_SECONDS = 60 * 60
const ONE_DAY_IN_SECONDS = 24 * ONE_HOUR_IN_SECONDS
// From 2026-12-06 the network-wide counter includes burn on unlisted cloud-engine subnets that no per-subnet data or cycle minting backs
const LISTED_SUBNETS_FROM = Date.UTC(2026, 11, 6) / 1e3

async function getCyclesBurnedFromNetworkTotal(options: FetchOptions) {
  const currentDay = await httpGet(`${API}/daily-stats?start=${options.startOfDay}&end=${options.endTimestamp - 1}`);
  const previousDay = await httpGet(`${API}/daily-stats?start=${options.startOfDay - ONE_DAY_IN_SECONDS}&end=${options.endTimestamp - ONE_DAY_IN_SECONDS - 1}`);
  return parseFloat(currentDay.daily_stats[0].total_cycle_burn_till_date) - parseFloat(previousDay.daily_stats[0].total_cycle_burn_till_date);
}

async function getCyclesBurnedOnListedSubnets(options: FetchOptions) {
  const { subnets } = await httpGet(`${API}/subnets`);
  let cyclesBurned = 0;

  const { errors } = await PromisePool.withConcurrency(6).for(subnets).process(async ({ subnet_id }: any) => {
    const { cycle_burn_rate } = await httpGet(`${API}/metrics/cycle-burn-rate?start=${options.startOfDay + ONE_HOUR_IN_SECONDS}&end=${options.startOfDay + ONE_DAY_IN_SECONDS}&step=${ONE_HOUR_IN_SECONDS}&subnet=${subnet_id}`);
    if (!cycle_burn_rate.length) return;
    const averageRate = cycle_burn_rate.reduce((sum: number, [, rate]: [number, string]) => sum + Number(rate), 0) / cycle_burn_rate.length;
    cyclesBurned += averageRate * ONE_DAY_IN_SECONDS;
  });
  if (errors.length) throw errors[0];
  if (!cyclesBurned) throw new Error(`No subnet cycle burn data for ${options.dateString}`);

  return cyclesBurned;
}

async function fetch(options: FetchOptions) {
  const cyclesBurned = options.startOfDay >= LISTED_SUBNETS_FROM
    ? await getCyclesBurnedOnListedSubnets(options)
    : await getCyclesBurnedFromNetworkTotal(options);
  const xdrBurned = cyclesBurned / 1e12;

  const rateUrl = `${API}/avg-icp-xdr-conversion-rates?start=${options.startOfDay}&end=${options.endTimestamp - 1}&step=86400`;

  const rateResponse = await httpGet(rateUrl);

  const ratePermyriad = Number(rateResponse.avg_icp_xdr_conversion_rates[0][1]);
  const xdrPerIcp = ratePermyriad / 1e4;

  const feesInIcp = xdrBurned / xdrPerIcp;

  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();

  dailyFees.addCGToken("internet-computer", feesInIcp, 'Transaction Fees');
  dailyRevenue.addCGToken("internet-computer", feesInIcp, 'Token Burn');

  return {
    dailyFees,
    dailyRevenue,
    dailyHoldersRevenue: dailyRevenue,
  };
}

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.ICP],
  start: '2021-05-10',
  protocolType: ProtocolType.CHAIN,
  methodology: {
    Fees: "Cycles consumed on the network converted to ICP equivalent using the daily average ICP/XDR conversion rate. From 2026-12-06 only cycles burned on the public subnets are counted; private cloud-engine subnets publish no per-subnet burn data.",
    Revenue: "Same as fees. Consumed cycles are destroyed, and node providers are paid from newly minted ICP rather than out of fees, so no part of the fee is paid to a supply side.",
    HoldersRevenue: "Same as revenue, as burns are deflationary benefiting holders.",
  },
  breakdownMethodology: {
    Fees: {
      'Transaction Fees': "Cycles consumed on the Internet Computer network, converted to ICP equivalent using the daily average ICP/XDR conversion rate.",
    },
    Revenue: {
      'Token Burn': "Cycles consumed are destroyed, so the whole fee is burned.",
    },
  }
};

export default adapter;
