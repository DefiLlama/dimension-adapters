import type { FetchOptions, SimpleAdapter } from '../adapters/types'
import { CHAIN } from '../helpers/chains'
import { id, formatUnits } from 'ethers'

const emitter = '0x71b01645eBE98A361DFa0F505e0f1B0966F15538'
const EVENT_LOG_1_ABI = 'event EventLog1(address msgSender, string eventName, string indexed eventNameHash, bytes32 indexed topic1, tuple(tuple(tuple(string key, address value)[] items, tuple(string key, address[] value)[] arrayItems) addressItems, tuple(tuple(string key, uint256 value)[] items, tuple(string key, uint256[] value)[] arrayItems) uintItems, tuple(tuple(string key, int256 value)[] items, tuple(string key, int256[] value)[] arrayItems) intItems, tuple(tuple(string key, bool value)[] items, tuple(string key, bool[] value)[] arrayItems) boolItems, tuple(tuple(string key, bytes32 value)[] items, tuple(string key, bytes32[] value)[] arrayItems) bytes32Items, tuple(tuple(string key, bytes value)[] items, tuple(string key, bytes[] value)[] arrayItems) bytesItems, tuple(tuple(string key, string value)[] items, tuple(string key, string[] value)[] arrayItems) stringItems) eventData)'

async function fetch(options: FetchOptions) {
  const dailyVolume = options.createBalances()
  const getEvents = (name: string) => options.getLogs({
    target: emitter,
    eventAbi: EVENT_LOG_1_ABI,
    topics: ['0x137a44067c8961cd7e1d876f4754a5a3a75989b4552f1843fc69c3b372def160', id(name)],
  })
  const [increases, decreases] = await Promise.all([getEvents('PositionIncrease'), getEvents('PositionDecrease')])
  const events = [...increases, ...decreases]
  let volume = 0n
  for (const event of events) {
    const size = event.eventData.uintItems.items.find((item: { key: string }) => item.key === 'sizeDeltaUsd')
    if (!size) throw new Error('Missing position size delta')
    volume += BigInt(size.value)
  }
  dailyVolume.addUSDValue(Number(formatUnits(volume, 30)))
  return { dailyVolume }
}

const adapter: SimpleAdapter = {
  version: 2,
  chains: [CHAIN.BSC],
  start: '2026-12-23',
  pullHourly: true,
  fetch,
  methodology: { Volume: 'Executed increases and decreases of perpetual positions, using each trader-side USD size change once.' },
}
export default adapter
