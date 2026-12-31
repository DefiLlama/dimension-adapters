import assert from 'node:assert/strict'
import { test } from 'node:test'
import axios from 'axios'
import { Balances } from '@defillama/sdk'
import type { FetchOptions } from '../adapters/types'
import { assertJupiterStatsPublished, getJupiterStatsRevenue } from './jupiter-stats'

const options = (dateString: string) => ({
  dateString, createBalances: () => new Balances({ chain: 'solana' }),
} as FetchOptions)

function rows(date: string, grossRevenueUsd: number) {
  return [
    { product: 'Perps', subproduct: 'perps', date, grossRevenueUsd, netRevenueUsd: 1 },
    { product: 'Lend', subproduct: 'lend', date, grossRevenueUsd, netRevenueUsd: 1 },
  ]
}

test('jupiter stats: share requests without mixing days', async t => {
  const previous = process.env.JUPITER_BULK_MODE
  t.after(() => {
    if (previous === undefined) delete process.env.JUPITER_BULK_MODE
    else process.env.JUPITER_BULK_MODE = previous
  })
  const requests: string[] = []
  const first = '2028-02-01'
  const last = '2028-02-29'
  const march = '2028-03-01'
  let data = [...rows(first, 10), ...rows(last, 20)]
  t.mock.method(axios, 'get', async (url: string) => {
    requests.push(url)
    return { status: 200, data: { asOf: '2028-03-02', data } }
  })

  process.env.JUPITER_BULK_MODE = 'true'
  const read = (date: string) => getJupiterStatsRevenue(options(date), { perps: 'fees' })
  const [a, b] = await Promise.all([read(first), read(last)])
  assert.equal(await a.dailyFees.getUSDValue(), 10)
  assert.equal(await b.dailyFees.getUSDValue(), 20)
  assert.equal(requests.length, 1)
  assert.ok(requests[0].endsWith('from=2028-02-01&to=2028-02-29'))

  await assert.rejects(read('2028-02-02'), /incomplete/)
  data = [...rows(march, 30).slice(0, 1), ...rows('2028-03-02', 40)]
  await assert.rejects(assertJupiterStatsPublished(options(march)), /no Lend/)
  data = rows(march, 30)
  await assertJupiterStatsPublished(options(march))
  await assert.rejects(read('2028-03-02'), /not published yet/)
  assert.equal(requests.length, 3)

  delete process.env.JUPITER_BULK_MODE
  await read(march)
  await read(march)
  assert.equal(requests.length, 4)
  assert.ok(requests[3].endsWith('from=2028-03-01&to=2028-03-01'))
})
