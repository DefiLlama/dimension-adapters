import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as sdk from '@defillama/sdk'
import type { FetchOptions } from '../adapters/types'
import { getVaultCountersAccruedWei } from './ethereum-l2'

const feeVaults = ['0x4200000000000000000000000000000000000011']

function blockOptions(firstBlock: number | null, lastBlock: number | null) {
  return {
    chain: 'rise',
    getFromBlock: async () => firstBlock,
    getToBlock: async () => lastBlock,
  } as FetchOptions
}

test('rejects invalid block bounds before reading either vault snapshot', async (t) => {
  const getBalances = t.mock.method(sdk.api2.eth, 'getBalances', async () => ({ output: [] }))
  const multiCall = t.mock.method(sdk.api2.abi, 'multiCall', async () => [])

  const invalidBounds = [
    [100, null],
    [null, 102],
    [0, 102],
    [100, 98],
    [100, 102.5],
  ]
  for (const [firstBlock, lastBlock] of invalidBounds) {
    await assert.rejects(
      getVaultCountersAccruedWei(blockOptions(firstBlock, lastBlock), feeVaults),
      /rise: invalid fee vault block range/,
      `first block ${firstBlock}, last block ${lastBlock}`,
    )
  }
  assert.equal(getBalances.mock.callCount(), 0)
  assert.equal(multiCall.mock.callCount(), 0)
})

test('reads fees between the block before the first block and the closing block', async (t) => {
  const getBalances = t.mock.method(sdk.api2.eth, 'getBalances', async ({ block }: { block: number }) => ({
    output: [{ balance: block === 99 ? '100' : '140' }],
  }))
  const multiCall = t.mock.method(sdk.api2.abi, 'multiCall', async ({ block }: { block: number }) => [
    block === 99 ? '20' : '30',
  ])

  assert.equal(await getVaultCountersAccruedWei(blockOptions(100, 102), feeVaults), 50n)
  assert.deepEqual(getBalances.mock.calls.map(({ arguments: [params] }) => params.block), [102, 99])
  assert.deepEqual(multiCall.mock.calls.map(({ arguments: [params] }) => params.block), [102, 99])
})

test('allows an empty window with matching snapshots at block zero', async (t) => {
  const getBalances = t.mock.method(sdk.api2.eth, 'getBalances', async () => ({ output: [{ balance: '100' }] }))
  const multiCall = t.mock.method(sdk.api2.abi, 'multiCall', async () => ['20'])

  assert.equal(await getVaultCountersAccruedWei(blockOptions(1, 0), feeVaults), 0n)
  assert.deepEqual(getBalances.mock.calls.map(({ arguments: [params] }) => params?.block), [0, 0])
  assert.deepEqual(multiCall.mock.calls.map(({ arguments: [params] }) => params?.block), [0, 0])
})
