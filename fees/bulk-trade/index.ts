import { FetchOptions, SimpleAdapter } from '../../adapters/types'
import { getCache, setCache } from '../../helpers/cache'
import { CHAIN } from '../../helpers/chains'
import { getDateString } from '../../helpers/utils'
import { httpGet } from '../../utils/fetchURL'

const FEE_STATE_URL = 'https://mainnet-api1.bulk.trade/api/v1/feeState'
const CACHE_SCHEMA = 2
const ACCOUNTING_TOLERANCE = 1e-6
const DAY_SECONDS = 24 * 60 * 60

type FeeCounters = {
  slot: number
  settledFills: number
  totalMakerFees: number
  totalTakerFees: number
  totalProtocolSettlement: number
}

type FeePolicy = {
  tiers: { maker_bps: number }[]
}

type FeeScope = {
  instrument: string
  active_policy: FeePolicy | null
}

type FeeState = FeeCounters & {
  stamp: number
  globalPolicyActive: boolean
  scopes: FeeScope[]
}

type FeeSnapshot = {
  capturedAt: number
  counters: FeeCounters
}

type FeeCache = {
  schema: number
  day: string
  baseline: FeeSnapshot
  latest: FeeSnapshot
}

type FeeWindow = {
  metrics: { fees: number; supplySideRevenue: number; revenue: number }
  cache: FeeCache
}

function counters(state: FeeCounters): FeeCounters {
  return {
    slot: state.slot,
    settledFills: state.settledFills,
    totalMakerFees: state.totalMakerFees,
    totalTakerFees: state.totalTakerFees,
    totalProtocolSettlement: state.totalProtocolSettlement,
  }
}

function validateCounters(state: FeeCounters) {
  if (!Number.isSafeInteger(state.slot) || state.slot < 0
    || !Number.isSafeInteger(state.settledFills) || state.settledFills < 0
    || !Number.isFinite(state.totalMakerFees) || state.totalMakerFees < 0
    || !Number.isFinite(state.totalTakerFees) || state.totalTakerFees > 0
    || !Number.isFinite(state.totalProtocolSettlement))
    throw new Error('BULK feeState contains invalid counters')
  if (Math.abs(state.totalMakerFees + state.totalTakerFees + state.totalProtocolSettlement) > ACCOUNTING_TOLERANCE)
    throw new Error('BULK feeState accounting identity failed')
}

function validatePolicy(state: FeeState) {
  if (state.globalPolicyActive !== true || !Array.isArray(state.scopes) || !state.scopes.length)
    throw new Error('BULK feeState scopes are invalid')
  const globalPolicy = state.scopes.find(scope => scope?.instrument === 'global')?.active_policy
  if (!globalPolicy || !Array.isArray(globalPolicy.tiers) || !globalPolicy.tiers.length)
    throw new Error('BULK feeState global policy is invalid')
  for (const scope of state.scopes) {
    if (!scope || typeof scope.instrument !== 'string'
      || !Object.prototype.hasOwnProperty.call(scope, 'active_policy')
      || (scope.active_policy !== null && typeof scope.active_policy !== 'object'))
      throw new Error('BULK feeState scopes are invalid')
    const policy = scope.active_policy
    if (policy && (!Array.isArray(policy.tiers) || !policy.tiers.length
      || policy.tiers.some(tier => typeof tier?.maker_bps !== 'number' || !Number.isFinite(tier.maker_bps) || tier.maker_bps !== 0)))
      throw new Error('BULK fee adapter requires zero base maker fees')
  }
}

function validateProgress(previous: FeeCounters, current: FeeCounters) {
  if (current.slot < previous.slot || current.settledFills < previous.settledFills
    || current.totalMakerFees < previous.totalMakerFees
    || current.totalTakerFees > previous.totalTakerFees)
    throw new Error('BULK feeState counters regressed')
}

function snapshotTime(state: FeeState) {
  if (!Number.isFinite(state.stamp) || state.stamp <= 0)
    throw new Error('BULK feeState stamp is missing')
  return Math.floor(state.stamp / 1e9) // stamp is in nanoseconds
}

// Linear estimate of the counters at 00:00 UTC, so fees from missed runs are not booked to the next day
function snapshotAtMidnight(before: FeeSnapshot, after: FeeSnapshot): FeeSnapshot {
  const midnight = Math.floor(after.capturedAt / DAY_SECONDS) * DAY_SECONDS
  const share = (midnight - before.capturedAt) / (after.capturedAt - before.capturedAt)
  const estimate = (key: keyof FeeCounters) => before.counters[key] + (after.counters[key] - before.counters[key]) * share
  return {
    capturedAt: midnight,
    counters: {
      slot: Math.floor(estimate('slot')),
      settledFills: Math.floor(estimate('settledFills')),
      totalMakerFees: estimate('totalMakerFees'),
      totalTakerFees: estimate('totalTakerFees'),
      totalProtocolSettlement: estimate('totalProtocolSettlement'),
    },
  }
}

function deriveFeeWindow(latest: FeeSnapshot, day: string, cached: FeeCache): FeeWindow {
  if (typeof cached.day !== 'string' || day < cached.day)
    throw new Error('BULK fee cache day regressed')
  validateCounters(cached.baseline.counters)
  validateCounters(cached.latest.counters)
  validateProgress(cached.baseline.counters, cached.latest.counters)
  validateProgress(cached.latest.counters, latest.counters)
  const baseline = day === cached.day ? cached.baseline : snapshotAtMidnight(cached.latest, latest)
  const metrics = {
    fees: -(latest.counters.totalTakerFees - baseline.counters.totalTakerFees),
    supplySideRevenue: latest.counters.totalMakerFees - baseline.counters.totalMakerFees,
    revenue: latest.counters.totalProtocolSettlement - baseline.counters.totalProtocolSettlement,
  }
  if (Math.abs(metrics.fees - metrics.supplySideRevenue - metrics.revenue) > ACCOUNTING_TOLERANCE)
    throw new Error('BULK daily fee accounting identity failed')
  return {
    metrics,
    cache: { schema: CACHE_SCHEMA, day, baseline, latest },
  }
}

async function fetch(options: FetchOptions) {
  const state: FeeState = await httpGet(FEE_STATE_URL)
  validateCounters(state)
  validatePolicy(state)
  const latest: FeeSnapshot = { capturedAt: snapshotTime(state), counters: counters(state) }
  // day from the snapshot time: options.dateString is still the previous day in the 00:00 UTC run
  const day = getDateString(latest.capturedAt)
  // the store-all run that crosses midnight keeps the hour it started, so stamp the record with the
  // snapshot's own UTC day instead of letting the runner book the new day's fees to the previous day
  const dayStart = Math.floor(latest.capturedAt / DAY_SECONDS) * DAY_SECONDS

  const cached = await getCache('bulk-trade', 'fee-state-v1')
  if (cached.schema !== CACHE_SCHEMA) {
    await setCache('bulk-trade', 'fee-state-v1', { schema: CACHE_SCHEMA, day, baseline: latest, latest })
    throw new Error('BULK fee cache is empty; baseline seeded for the next run')
  }
  const { metrics, cache } = deriveFeeWindow(latest, day, cached as FeeCache)
  await setCache('bulk-trade', 'fee-state-v1', cache)

  const dailyFees = options.createBalances()
  const dailySupplySideRevenue = options.createBalances()
  const dailyRevenue = options.createBalances()
  dailyFees.addUSDValue(metrics.fees, 'Taker Trading Fees')
  dailySupplySideRevenue.addUSDValue(metrics.supplySideRevenue, 'Trading Fees To Makers')
  dailyRevenue.addUSDValue(metrics.revenue, 'Trading Fees After Maker Rebates')
  return { timestamp: dayStart, dailyFees, dailyUserFees: dailyFees, dailySupplySideRevenue, dailyRevenue, dailyProtocolRevenue: dailyRevenue }
}

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.BULK],
  start: '2026-09-05',
  runAtCurrTime: true,
  allowNegativeValue: true, // A carried rebate reserve can make net revenue negative for a sampling window.
  methodology: {
    Fees: 'Taker trading fees measured from daily changes in BULK mainnet cumulative fee settlement.',
    SupplySideRevenue: 'Realized trading-fee rebates credited to makers during the sampling window.',
    Revenue: 'Net fee settlement after realized maker rebates during the sampling window.',
    ProtocolRevenue: 'Net fee settlement allocated to the BULK protocol treasury after realized maker rebates.',
  },
  breakdownMethodology: {
    Fees: { 'Taker Trading Fees': 'Taker trading fees charged during the sampling window.' },
    UserFees: { 'Taker Trading Fees': 'Taker trading fees debited from users during the sampling window.' },
    SupplySideRevenue: { 'Trading Fees To Makers': 'Realized trading-fee rebates credited to makers.' },
    Revenue: { 'Trading Fees After Maker Rebates': 'Net trading-fee settlement after realized maker rebates.' },
    ProtocolRevenue: { 'Trading Fees After Maker Rebates': 'Net trading-fee settlement allocated to the BULK protocol treasury.' },
  },
}

export default adapter
