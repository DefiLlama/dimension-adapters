import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CHAIN } from '../../helpers/chains'
import runAdapter from './runAdapter'

async function fetchWindow(seconds: number) {
  const result = await runAdapter({
    module: {
      version: 2,
      pullHourly: true,
      chains: [CHAIN.OFF_CHAIN],
      start: '2025-01-01',
      fetch: async ({ createBalances }) => {
        const dailyFees = createBalances()
        dailyFees.addUSDValue(0.123456, 'swap fees')
        return { dailyVolume: 10.49, dailyFees, dailyRevenue: dailyFees.clone() }
      },
    },
    endTimestamp: Date.UTC(2026, 11, 28) / 1000,
    runWindowInSeconds: seconds,
    withMetadata: true,
  })
  if (!('response' in result)) throw new Error('missing metadata')
  return result
}

test('keeps hourly values and fee labels precise before aggregation', async () => {
  const { response, adaptorRecordV2JSON } = await fetchWindow(3600)
  assert.equal(response[0].dailyVolume, 10.49)
  assert.equal(response[0].dailyFees, 0.123456)
  assert.equal(adaptorRecordV2JSON.aggregated.dailyVolume.value, 10.49)
  assert.equal(adaptorRecordV2JSON.breakdownByLabel.dailyFees['swap fees'], 0.123456)
})

test('a full day still uses the existing rounding rules', async () => {
  const { response } = await fetchWindow(86400)
  assert.equal(response[0].dailyVolume, 10)
  assert.equal(response[0].dailyFees, 0.1235)
})
