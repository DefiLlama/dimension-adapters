type HourlyRow = { chain: string } & Record<string, unknown>
type DailyTotals = Record<string, Record<string, number>>

const closingMetrics = new Set(['openInterestAtEnd', 'longOpenInterestAtEnd', 'shortOpenInterestAtEnd'])

export function addHourlyRows(totals: DailyTotals, rows: HourlyRow[], isLastHour: boolean) {
  for (const row of rows) {
    if (!row.chain) continue
    for (const [key, value] of Object.entries(row)) {
      if (typeof value !== 'number' || key === 'timestamp' || key === 'startTimestamp') continue
      // a missing closing snapshot must not fall back to an earlier hour
      if (!isLastHour && closingMetrics.has(key)) continue
      const chain = (totals[row.chain] ??= {})
      chain[key] = (chain[key] ?? 0) + value
    }
  }
}
