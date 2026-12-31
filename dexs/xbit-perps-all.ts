import BigNumber from 'bignumber.js';
import { FetchOptions, SimpleAdapter } from '../adapters/types';
import { CHAIN } from '../helpers/chains';
import { METRIC } from '../helpers/metrics';
import { httpGet } from '../utils/fetchURL';

// XBIT Perps v3 matches orders off-chain, so the figures come from XBIT's public daily stats API,
// which serves one stored snapshot per closed UTC day: GET /v1/stats/daily?date=YYYY-MM-DD
// A day is published from 06:00 UTC on the next day. Until then the API answers 409 and the adapter throws.
const API = 'https://api.xbit.com/defillama';

export const START = '2026-12-14';

const TRADING_FEES_TO_REFERRERS = 'Trading Fees To Referrers';
const TRADING_FEES_TO_PROTOCOL = 'Trading Fees To Protocol';

function amount(value: unknown, field: string): BigNumber {
  if (typeof value !== 'string' || !/^\d+(\.\d+)?$/.test(value))
    throw new Error(`XBIT: invalid ${field}`);
  return new BigNumber(value);
}

export async function fetchDay(date: string) {
  // httpGet throws on a non-200 answer (day not stored yet, date before the first day) and on an empty body.
  const data = await httpGet(`${API}/v1/stats/daily?date=${date}`, { timeout: 30000 });
  if (data?.date !== date || !data.perps) throw new Error(`XBIT: no perps data for ${date}`);
  const { perps } = data;
  if (typeof perps.commissionIncluded !== 'boolean') throw new Error('XBIT: invalid commissionIncluded');

  const volume = amount(perps.volume, 'volume');
  const fees = amount(perps.fees, 'fees');
  const openInterest = amount(perps.openInterest, 'openInterest');

  // commissionIncluded false: referral commission was not read, so the fee split is unknown, not zero.
  let commission: { supplySide: BigNumber; revenue: BigNumber } | null = null;
  if (perps.commissionIncluded) {
    const supplySide = amount(perps.supplySideRevenue, 'supplySideRevenue');
    const revenue = amount(perps.revenue, 'revenue');
    if (!fees.eq(revenue.plus(supplySide))) throw new Error('XBIT: fees != revenue + supplySideRevenue');
    commission = { supplySide, revenue };
  }

  return { volume, fees, openInterest, commission };
}

const fetch = async (options: FetchOptions) => {
  const { volume, fees, commission } = await fetchDay(options.dateString);

  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  dailyVolume.addUSDValue(volume.toNumber());
  dailyFees.addUSDValue(fees.toNumber(), METRIC.TRADING_FEES);
  const result = { dailyVolume, dailyFees, dailyUserFees: dailyFees.clone() };
  if (!commission) return result;

  const dailySupplySideRevenue = options.createBalances();
  const dailyRevenue = options.createBalances();
  dailySupplySideRevenue.addUSDValue(commission.supplySide.toNumber(), TRADING_FEES_TO_REFERRERS);
  dailyRevenue.addUSDValue(commission.revenue.toNumber(), TRADING_FEES_TO_PROTOCOL);
  return { ...result, dailySupplySideRevenue, dailyRevenue, dailyProtocolRevenue: dailyRevenue.clone() };
};

const methodology = {
  Volume: 'XBIT Perps v3 only for now. Single-sided traded notional (each fill counted once), including market maker and internal accounts, self-trades and liquidations. Auto-deleveraging (ADL) trades are excluded.',
  Fees: 'Trading fees paid on XBIT Perps v3, net of rebates, promotions, subsidies and voucher discounts. Only trading fees are counted; risk reserve and market maker funding income are not included.',
  UserFees: 'Trading fees paid by users on XBIT Perps v3, net of rebates, promotions, subsidies and voucher discounts.',
  Revenue: 'XBIT Perps v3 trading fees kept by the protocol after referral commissions and referral fee discounts. Reported only for days whose referral commission is known.',
  SupplySideRevenue: 'Referral commissions and referral fee discounts paid out of XBIT Perps v3 trading fees, counted on the UTC day they are released (normally about an hour after the trade). Reported only for days whose referral commission is known.',
  ProtocolRevenue: 'XBIT Perps v3 trading fees sent to the protocol after referral commissions and referral fee discounts. Reported only for days whose referral commission is known.',
};

const breakdownMethodology = {
  Fees: { [METRIC.TRADING_FEES]: 'Trading fees paid on XBIT Perps v3, net of rebates, promotions, subsidies and voucher discounts.' },
  UserFees: { [METRIC.TRADING_FEES]: 'Trading fees paid by users on XBIT Perps v3, net of rebates, promotions, subsidies and voucher discounts.' },
  SupplySideRevenue: { [TRADING_FEES_TO_REFERRERS]: 'Trading fees paid out as referral commissions and referral fee discounts, counted on the day they are released.' },
  Revenue: { [TRADING_FEES_TO_PROTOCOL]: 'Trading fees kept by the protocol after referral commissions and referral fee discounts.' },
  ProtocolRevenue: { [TRADING_FEES_TO_PROTOCOL]: 'Trading fees sent to the protocol after referral commissions and referral fee discounts.' },
};

const adapter: SimpleAdapter = {
  version: 1,
  chains: [CHAIN.OFF_CHAIN],
  fetch,
  start: START,
  // Referral commission comes from a second source. If it is late, the API publishes the day with
  // commissionIncluded: false and only gross fees are reported: a zero or revenue = fees would be a guess.
  skipBreakdownValidation: true,
  methodology,
  breakdownMethodology,
};

export default adapter;
