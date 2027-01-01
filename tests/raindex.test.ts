import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Interface, ZeroAddress, ZeroHash } from 'ethers'
import type { FetchOptions, FetchV2 } from '../adapters/types'
import adapter, { ABI_V5_V6 } from '../dexs/raindex'

const fetch = adapter.adapter!.base.fetch as FetchV2
const abi = new Interface([ABI_V5_V6.events.TakeOrderV3])
const take = abi.getEvent('TakeOrderV3')!
const usdc = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
const input = '0xfffffff80000000000000000000000000000000000000000000000005e892481'

function trade(token: string) {
  const order = [ZeroAddress, [ZeroAddress, ZeroAddress, '0x'], [], [[token, ZeroHash]], ZeroHash]
  return abi.encodeEventLog(take, [ZeroAddress, [order, 0, 0, []], input, ZeroHash])
}

type Batch = { target?: string, permitFailure?: boolean, calls: { target?: string, params?: string[] }[] }

function fixture(failure?: 'logs' | 'conversion' | 'empty') {
  const amounts: [string, string][] = []
  const options = {
    api: {
      chain: 'base',
      multiCall: async ({ target, permitFailure, calls }: Batch) => {
        if (!target) return calls.map(call => call.target === usdc ? '6' : null)
        if (failure === 'conversion') {
          if (permitFailure) return [null]
          throw new Error('conversion failed')
        }
        assert.deepEqual(calls, [{ params: [input, '6'] }])
        return [['15860460', false]]
      },
    },
    createBalances: () => ({ add: (token: string, amount: string) => amounts.push([token, amount]) }),
    getLogs: async ({ targets, topic }: { targets: string[], topic: string }) => {
      if (failure === 'logs' && topic === take.topicHash) throw new Error('logs failed')
      return targets.map((_, i) => topic === take.topicHash && i === 0 && failure !== 'empty'
        ? [trade(ZeroAddress), trade(usdc)] : [])
    },
  } as unknown as FetchOptions
  return { options, amounts }
}

test('a failed orderbook cannot publish a partial total', async () => {
  await assert.rejects(fetch(fixture('logs').options), /logs failed/)
})

test('a failed float conversion cannot publish zero', async () => {
  await assert.rejects(fetch(fixture('conversion').options), /conversion failed/)
})

test('a missing decimals value does not shift the next trade to another token', async () => {
  const { options, amounts } = fixture()
  await fetch(options)
  assert.deepEqual(amounts, [[usdc, '15860460']])
})

test('accepts a successful empty window', async () => {
  const { options, amounts } = fixture('empty')
  await fetch(options)
  assert.deepEqual(amounts, [])
})
