import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addHourlyRows } from './hourly'

test('adds volume across 24 hours but keeps only closing open interest', () => {
  const totals = {}
  const snapshot = { openInterestAtEnd: 100, longOpenInterestAtEnd: 60, shortOpenInterestAtEnd: 40 }
  for (let hour = 0; hour < 24; hour++) {
    addHourlyRows(totals, [{ chain: 'robinhood', timestamp: hour * 3600, dailyVolume: 10, ...snapshot }], hour === 23)
  }
  assert.deepEqual(totals, { robinhood: { dailyVolume: 240, ...snapshot } })
})

test('uses the last requested hour of a partial day, including zero', () => {
  const totals = {}
  addHourlyRows(totals, [
    { chain: 'base', dailyFees: 2, openInterestAtEnd: 50 },
    { chain: 'arbitrum', dailyFees: 4, openInterestAtEnd: 70 },
  ], false)
  addHourlyRows(totals, [
    { chain: 'arbitrum', dailyFees: 3, openInterestAtEnd: 45 },
    { chain: 'base', dailyFees: 1, openInterestAtEnd: 0 },
  ], true)
  assert.deepEqual(totals, {
    base: { dailyFees: 3, openInterestAtEnd: 0 },
    arbitrum: { dailyFees: 7, openInterestAtEnd: 45 },
  })
})

test('does not carry forward a missing closing metric or chain', () => {
  const totals = {}
  addHourlyRows(totals, [
    { chain: 'base', dailyVolume: 10, openInterestAtEnd: 50 },
    { chain: 'arbitrum', dailyVolume: 20, openInterestAtEnd: 70 },
  ], false)
  addHourlyRows(totals, [{ chain: 'base', dailyVolume: 5 }], true)
  assert.deepEqual(totals, { base: { dailyVolume: 15 }, arbitrum: { dailyVolume: 20 } })
})
