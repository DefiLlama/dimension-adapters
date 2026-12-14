import { FetchOptions } from "../adapters/types"
import { fetchURLAutoHandleRateLimit } from "../utils/fetchURL"

// Jupiter's daily revenue by product and subproduct, from 2026-01-01.
const STATS_API = 'https://api.jup.ag/stats/v1/revenue'

export const JUPITER_STATS_API_START = '2026-01-01'
export const JUPITER_STATS_API_START_TS = 1767225600 // 2026-01-01

type StatsRow = {
  date: string
  product: string
  subproduct: string
  grossRevenueUsd: number | null
  netRevenueUsd: number | null
}

const dayCache: Record<string, Promise<{ asOf: string, data: StatsRow[] }>> = {}

// One call per day returns every subproduct, shared by all Jupiter adapters in the run.
async function getDay(day: string) {
  // Keyless calls are limited to 5 per 10 seconds; the fetch retries after a pause.
  if (!dayCache[day]) dayCache[day] = fetchURLAutoHandleRateLimit(`${STATS_API}?breakdown=subproduct&interval=daily&from=${day}&to=${day}`, 5)
    .catch((e: any) => { delete dayCache[day]; throw e })
  let res = await dayCache[day]
  if (!res?.asOf || !Array.isArray(res.data)) throw new Error(`Jupiter stats API: no response for ${day}`)
  // A single-day query can return a stale partial response even when a wider query has the completed day.
  if (day >= res.asOf) {
    const previousDay = new Date(Date.parse(`${day}T00:00:00Z`) - 86400 * 1000).toISOString().slice(0, 10)
    dayCache[day] = fetchURLAutoHandleRateLimit(`${STATS_API}?breakdown=subproduct&interval=daily&from=${previousDay}&to=${day}`, 5)
      .catch((e: any) => { delete dayCache[day]; throw e })
    res = await dayCache[day]
    if (!res?.asOf || !Array.isArray(res.data)) throw new Error(`Jupiter stats API: no response for ${day}`)
  }
  // Released with a two-day lag. The asOf day itself is still being filled: on 2026-12-10 the asOf day 2026-12-07 had
  // no Perps, Lend or JupUSD rows and a fifth of the Aggregator's usual fees, so only days before asOf are published.
  if (day >= res.asOf) throw new Error(`Jupiter stats API: ${day} is not published yet (asOf ${res.asOf})`)
  // Perps and Lend have a row on every day since 2026-01-01: a day without one is not fully published.
  const rows = res.data.filter((row) => row.date === day)
  for (const anchor of ['Perps/perps', 'Lend/lend'])
    if (!rows.some((row) => `${row.product}/${row.subproduct}` === anchor)) throw new Error(`Jupiter stats API: ${day} has no ${anchor} row, the day is incomplete`)
  return rows
}

// Throws if the day is not published yet. Called before a Dune or Allium query so an unpublished day costs nothing.
export async function assertJupiterStatsPublished(options: FetchOptions) {
  await getDay(options.dateString)
}

type Labels = string | { fees: string, revenue: string, supplySide: string }

// Gross and net per subproduct for the day. A subproduct with no row on a published day had no revenue.
// Keys are a subproduct ("dca") or, for the "other" subproduct that several products share, "Product/subproduct" ("VRFD/other").
// A plain label is used for fees, revenue and supply side; an object gives each its own destination label.
export async function getJupiterStatsRevenue(options: FetchOptions, labels: Record<string, Labels>) {
  // an undefined label would silently skip the subproduct and store a zero day
  for (const [subproduct, label] of Object.entries(labels)) if (!label) throw new Error(`Jupiter stats API: no label for ${subproduct}`)
  const rows = await getDay(options.dateString)
  const dailyFees = options.createBalances()
  const dailyRevenue = options.createBalances()
  const dailySupplySideRevenue = options.createBalances()

  for (const row of rows) {
    const label = labels[`${row.product}/${row.subproduct}`] ?? labels[row.subproduct]
    if (!label) continue
    if (row.grossRevenueUsd === null || row.netRevenueUsd === null) throw new Error(`Jupiter stats API: null value for ${row.subproduct} on ${options.dateString}`)
    const l = typeof label === 'string' ? { fees: label, revenue: label, supplySide: label } : label
    dailyFees.addUSDValue(row.grossRevenueUsd, l.fees)
    dailyRevenue.addUSDValue(row.netRevenueUsd, l.revenue)
    dailySupplySideRevenue.addUSDValue(row.grossRevenueUsd - row.netRevenueUsd, l.supplySide)
  }

  return { dailyFees, dailyRevenue, dailySupplySideRevenue }
}
