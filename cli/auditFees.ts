import axios from 'axios'

const day = 86400
const rules = {
  fees: ['dailyVolume', 'dailyFees'],
  revenue: ['dailyFees', 'dailyRevenue'],
  holders: ['dailyRevenue', 'dailyHoldersRevenue'],
  protocol: ['dailyRevenue', 'dailyProtocolRevenue'],
}

const date = (time: number) => new Date(time * 1000).toISOString().slice(0, 10)

function parseDay(value: string) {
  const time = Date.parse(value + 'T00:00:00Z') / 1000
  if (!Number.isFinite(time) || date(time) !== value) throw new Error('expected a valid yyyy-mm-dd date')
  return time
}

export function parseArgs(args: string[]) {
  const [slug, chain, from, through, rule, rate, tolerance = '10'] = args
  if (args.length < 6 || args.length > 7 || !/^[a-z0-9-]+$/.test(slug) || !chain || !Object.prototype.hasOwnProperty.call(rules, rule))
    throw new Error('usage: auditFees <slug> <chain> <from> <through> <fees|revenue|holders|protocol> <bps> [tolerance percent]')

  const start = parseDay(from)
  const end = parseDay(through)
  if (start > end || end + day > Date.now() / 1000) throw new Error('choose a range of completed utc days')
  const bps = Number(rate)
  const percent = Number(tolerance)
  if (!rate.trim() || !Number.isFinite(bps) || bps < 0 || bps > 10000) throw new Error('expected 0 to 10000 basis points')
  if (!tolerance.trim() || !Number.isFinite(percent) || percent < 0 || percent >= 100) throw new Error('expected a tolerance from 0 to under 100 percent')
  const [source, target] = rules[rule as keyof typeof rules]
  return { slug, chain, start, end, source, target, bps, percent }
}

type Options = ReturnType<typeof parseArgs>
type Breakdown = [number, Record<string, Record<string, number | null>>][]

export function series(rows: Breakdown, { chain, start, end }: Options) {
  if (!Array.isArray(rows) || !rows.length) throw new Error('missing daily breakdown')
  const days = new Map<number, number | null>()
  let found = false
  for (const [time, chains] of rows) {
    if (!Number.isInteger(time) || time % day !== 0) throw new Error('invalid daily timestamp')
    if (!Object.prototype.hasOwnProperty.call(chains, chain)) continue
    found = true
    if (time < start || time > end) continue
    const row = chains[chain]
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error(`invalid breakdown on ${date(time)}`)
    const values = Object.values(row)
    if (values.length !== 1) throw new Error(`expected a single protocol on ${date(time)}`)
    const [value] = values
    if ((value !== null && !Number.isFinite(value)) || days.has(time)) throw new Error(`invalid or duplicate value on ${date(time)}`)
    days.set(time, value)
  }
  if (!found) throw new Error(`chain not found: ${chain} (case sensitive)`)
  return days
}

export function compare(options: Options, source: ReturnType<typeof series>, target: ReturnType<typeof series>) {
  const { start, end, bps, percent } = options
  const findings = []
  let compared = 0
  let flagged = 0
  for (let time = start; time <= end; time += day) {
    const input = source.get(time)
    const actual = target.get(time)
    if (input == null || actual == null) {
      const missing = []
      if (input == null) missing.push(options.source)
      if (actual == null) missing.push(options.target)
      findings.push({ date: date(time), missing })
      continue
    }
    compared++
    const expected = input * bps / 10000
    const difference = expected - actual
    // published dollar amounts can be rounded on both sides
    const tolerance = Math.max(1, Math.abs(expected) * percent / 100)
    // subtraction can put a value just beyond the exact boundary
    const noise = Number.EPSILON * Math.max(1, Math.abs(expected), Math.abs(actual)) * 4
    if (Math.abs(difference) > tolerance + noise) {
      flagged++
      findings.push({ date: date(time), input, actual, expected, difference: Number(difference.toFixed(6)) })
    }
  }
  return { compared, flagged, missingDays: findings.length - flagged, findings }
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  const { slug, chain, source, target, bps, percent } = options
  const [inputs, outputs] = await Promise.all([source, target].map(async metric => {
    const type = metric === 'dailyVolume' ? 'dexs' : 'fees'
    const { data } = await axios.get(`https://api.llama.fi/summary/${type}/${slug}`, {
      params: { dataType: metric }, timeout: 30000,
    })
    return series(data.totalDataChartBreakdown, options)
  }))
  console.log(JSON.stringify({
    slug, chain, from: date(options.start), through: date(options.end), source, target, bps,
    tolerancePercent: percent, ...compare(options, inputs, outputs),
  }, null, 2))
}

if (require.main === module) main().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
