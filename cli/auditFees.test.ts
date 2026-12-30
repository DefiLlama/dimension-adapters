import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compare, parseArgs, series } from './auditFees'

const args = ['quickswap-dex', 'Polygon', '2026-05-13', '2026-05-15', 'fees', '30']
const options = parseArgs(args)
const { start, end } = options
const middle = start + 86400

test('matches by day and chain, including the last day', () => {
  const volume = series([
    [end, { Polygon: { dex: 100000 } }],
    [start, { Base: { dex: 52752 }, Polygon: { dex: 109063814 } }],
    [middle, { Polygon: { dex: 100000 } }],
  ], options)
  const fees = series([
    [start, { Polygon: { dex: 595 }, Base: { dex: 158 } }],
    [middle, { Polygon: { dex: 330 } }],
    [end, { Polygon: { dex: 331 } }],
  ], options)
  assert.deepEqual(compare(options, volume, fees), {
    compared: 3, flagged: 2, missingDays: 0,
    findings: [
      { date: '2026-05-13', input: 109063814, actual: 595, expected: 327191.442, difference: 326596.442 },
      { date: '2026-05-15', input: 100000, actual: 331, expected: 300, difference: -31 },
    ],
  })
})

test('keeps a reported zero distinct from null and absent days', () => {
  const volume = series([[start, { Polygon: { dex: 10000 } }], [middle, { Polygon: { dex: 0 } }]], options)
  const fees = series([[start, { Polygon: { dex: 0 } }], [middle, { Polygon: { dex: null } }]], options)
  assert.deepEqual(compare(options, volume, fees), {
    compared: 1, flagged: 1, missingDays: 2,
    findings: [
      { date: '2026-05-13', input: 10000, actual: 0, expected: 30, difference: 30 },
      { date: '2026-05-14', missing: ['dailyFees'] },
      { date: '2026-05-15', missing: ['dailyVolume', 'dailyFees'] },
    ],
  })
})

test('checks a revenue split and allows a dollar of rounding', () => {
  const split = parseArgs([...args.slice(0, 4), 'holders', '7000', '0'])
  assert.equal(split.source, 'dailyRevenue')
  assert.equal(split.target, 'dailyHoldersRevenue')
  const revenue = new Map([[start, 100], [middle, 100], [end, 0]])
  const holders = new Map([[start, 80], [middle, 69], [end, 0]])
  assert.deepEqual(compare(split, revenue, holders).findings, [
    { date: '2026-05-13', input: 100, actual: 80, expected: 70, difference: -10 },
  ])
})

test('rejects ambiguous, malformed and duplicate rows', () => {
  const row = { Polygon: { dex: 1 } }
  assert.throws(() => series([], options))
  assert.throws(() => series([[start, { Base: { dex: 1 } }]], options))
  assert.throws(() => series([[start, { Polygon: { a: 1, b: 2 } }]], options))
  assert.throws(() => series([[start, row], [start, row]], options))
  assert.throws(() => series([[start + 1, row]], options))
  assert.throws(() => series([[start, { Polygon: { dex: NaN } }]], options))
})

test('rejects invalid ranges, rules, rates and tolerances', () => {
  for (const [index, value] of [[2, '2026-02-30'], [3, '2026-05-12'], [3, '2999-01-01'],
    [4, 'constructor'], [5, 'NaN'], [5, '-1'], [5, '10001'], [6, '100']] as const) {
    const invalid = [...args]
    invalid[index] = value
    assert.throws(() => parseArgs(invalid))
  }
})

test('ignores floating-point noise at both tolerance boundaries', () => {
  const volume = new Map([[start, 6000], [middle, 6000], [end, 6000]])
  const fees = new Map([[start, 19.8], [middle, 16.2], [end, 19.81]])
  assert.deepEqual(compare(options, volume, fees).findings, [
    { date: '2026-05-15', input: 6000, actual: 19.81, expected: 18, difference: -1.81 },
  ])

  const strict = { ...options, percent: 0 }
  const small = new Map([[start, 380], [middle, 380], [end, 380]])
  const reported = new Map([[start, 2.14], [middle, 0.14], [end, 0.13]])
  assert.deepEqual(compare(strict, small, reported).findings, [
    { date: '2026-05-15', input: 380, actual: 0.13, expected: 1.14, difference: 1.01 },
  ])
})
