import { FetchOptions, SimpleAdapter } from '../../adapters/types'
import { getCache, setCache } from '../../helpers/cache'
import { CHAIN } from '../../helpers/chains'
import { httpGet } from '../../utils/fetchURL'

const FEE_STATE_URL = 'https://mainnet-api1.bulk.trade/api/v1/feeState'
const CACHE_SCHEMA = 3
const ACCOUNTING_TOLERANCE = 1e-6
const DAY_SECONDS = 24 * 60 * 60
// The day's fees are measured from the last snapshot taken before the day's 00:00 UTC. The runner may
// process this adapter once a day, so that snapshot can be almost a day old when the day ends; a window
// wider than two days means a whole day had no snapshot at all.
const MAX_WINDOW_SECONDS = 2 * DAY_SECONDS
const CHECKPOINT_RETENTION_SECONDS = 10 * DAY_SECONDS
const MAX_CHECKPOINTS = 400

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
  checkpoints: FeeSnapshot[]
}

type FeeWindow = {
  metrics: { fees: number; supplySideRevenue: number; revenue: number }
  cache: FeeCache
  staleSeconds?: number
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

function isValidSnapshot(snapshot: any): snapshot is FeeSnapshot {
  if (!snapshot || typeof snapshot !== 'object') return false
  if (!Number.isFinite(snapshot.capturedAt) || snapshot.capturedAt <= 0) return false
  try {
    validateCounters(snapshot.counters)
    return true
  } catch (e) {
    return false
  }
}

function readSnapshots(cached: any): FeeSnapshot[] {
  if (!cached || typeof cached !== 'object') return []
  if (cached.schema === CACHE_SCHEMA && Array.isArray(cached.checkpoints))
    return cached.checkpoints.filter(isValidSnapshot)
  // schema 2 kept only the day's baseline and latest snapshots; both are real observations, keep them
  if (cached.schema === 2)
    return [cached.baseline, cached.latest].filter(isValidSnapshot)
  return []
}

function buildCheckpoints(snapshots: FeeSnapshot[], latest: FeeSnapshot): FeeSnapshot[] {
  const oldest = latest.capturedAt - CHECKPOINT_RETENTION_SECONDS
  const byTime = new Map<number, FeeSnapshot>()
  for (const snapshot of snapshots) {
    if (snapshot.capturedAt >= oldest) byTime.set(snapshot.capturedAt, snapshot)
  }
  byTime.set(latest.capturedAt, latest)
  return [...byTime.values()].sort((a, b) => a.capturedAt - b.capturedAt).slice(-MAX_CHECKPOINTS)
}

function deriveFeeWindow(current: FeeState, cached: FeeCache | undefined): FeeWindow {
  validateCounters(current)
  validatePolicy(current)
  const latest: FeeSnapshot = { capturedAt: snapshotTime(current), counters: counters(current) }
  const checkpoints = buildCheckpoints(readSnapshots(cached), latest)
  const cache: FeeCache = { schema: CACHE_SCHEMA, checkpoints }
  const seed = { metrics: { fees: 0, supplySideRevenue: 0, revenue: 0 }, cache }
  // the day's fees are the delta since the last snapshot before today's 00:00 UTC, so the anchor never
  // moves when runs land late in the day or the runner misses a run
  const dayStart = Math.floor(latest.capturedAt / DAY_SECONDS) * DAY_SECONDS
  const anchor = checkpoints.filter(snapshot => snapshot.capturedAt < dayStart).pop()
  if (!anchor) return seed
  const windowSeconds = latest.capturedAt - anchor.capturedAt
  if (windowSeconds > MAX_WINDOW_SECONDS) return { ...seed, staleSeconds: windowSeconds }
  validateProgress(anchor.counters, latest.counters)
  const metrics = {
    fees: -(latest.counters.totalTakerFees - anchor.counters.totalTakerFees),
    supplySideRevenue: latest.counters.totalMakerFees - anchor.counters.totalMakerFees,
    revenue: latest.counters.totalProtocolSettlement - anchor.counters.totalProtocolSettlement,
  }
  if (Math.abs(metrics.fees - metrics.supplySideRevenue - metrics.revenue) > ACCOUNTING_TOLERANCE)
    throw new Error('BULK daily fee accounting identity failed')
  return { metrics, cache }
}

async function fetch(options: FetchOptions) {
  const state: FeeState = await httpGet(FEE_STATE_URL)
  const cached = await getCache('bulk-trade', 'fee-state-v1')
  const { metrics, cache, staleSeconds } = deriveFeeWindow(state, cached as FeeCache)
  await setCache('bulk-trade', 'fee-state-v1', cache)
  if (staleSeconds)
    throw new Error(`BULK feeState window is ${Math.round(staleSeconds / 3600)}h, over 48h; no snapshot from the previous day`)

  const dailyFees = options.createBalances()
  const dailySupplySideRevenue = options.createBalances()
  const dailyRevenue = options.createBalances()
  dailyFees.addUSDValue(metrics.fees, 'Taker Trading Fees')
  dailySupplySideRevenue.addUSDValue(metrics.supplySideRevenue, 'Trading Fees To Makers')
  dailyRevenue.addUSDValue(metrics.revenue, 'Trading Fees After Maker Rebates')
  return { dailyFees, dailyUserFees: dailyFees, dailySupplySideRevenue, dailyRevenue, dailyProtocolRevenue: dailyRevenue }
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
