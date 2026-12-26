import { id } from 'ethers'
import type { FetchOptions } from '../adapters/types'

// BSC EventEmitter. A fill uses either compact events or the standard GMX envelope.
export const emitter = '0x71b01645eBE98A361DFa0F505e0f1B0966F15538'
const EVENT_LOG_1_ABI = 'event EventLog1(address msgSender, string eventName, string indexed eventNameHash, bytes32 indexed topic1, tuple(tuple(tuple(string key, address value)[] items, tuple(string key, address[] value)[] arrayItems) addressItems, tuple(tuple(string key, uint256 value)[] items, tuple(string key, uint256[] value)[] arrayItems) uintItems, tuple(tuple(string key, int256 value)[] items, tuple(string key, int256[] value)[] arrayItems) intItems, tuple(tuple(string key, bool value)[] items, tuple(string key, bool[] value)[] arrayItems) boolItems, tuple(tuple(string key, bytes32 value)[] items, tuple(string key, bytes32[] value)[] arrayItems) bytes32Items, tuple(tuple(string key, bytes value)[] items, tuple(string key, bytes[] value)[] arrayItems) bytesItems, tuple(tuple(string key, string value)[] items, tuple(string key, string[] value)[] arrayItems) stringItems) eventData)'

export function standardEvents(options: FetchOptions, name: string) {
  return options.getLogs({
    target: emitter,
    eventAbi: EVENT_LOG_1_ABI,
    topics: ['0x137a44067c8961cd7e1d876f4754a5a3a75989b4552f1843fc69c3b372def160', id(name)],
    onlyArgs: false,
  })
}

export function amount(data: any, key: string): bigint {
  const item = data.uintItems.items.find((i: { key: string }) => i.key === key)
  if (!item) throw new Error('Missing Ours field: ' + key)
  return BigInt(item.value)
}
