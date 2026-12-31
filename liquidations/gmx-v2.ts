import { ethers } from 'ethers'
import { FetchOptions, SimpleAdapter } from '../adapters/types'
import { CHAIN } from '../helpers/chains';

// GMX v2 EventEmitter EventLog1 for PositionDecrease with orderType == 7 (Order.OrderType.Liquidation)
// GMX prices have (30 - tokenDecimals) precision, so collateralDeltaAmount * price is a 30-decimal USD value.
export const config: Record<string, { eventEmitter: string; dataStore: string; start: string }> = {
  [CHAIN.ARBITRUM]: {
    eventEmitter: '0xC8ee91A54287DB53897056e12D9819156D3822Fb',
    dataStore: '0xFD70de6b91282D8017aA4E741e9Ae325CAb992d8',
    start: '2023-08-01',
  },
  [CHAIN.AVAX]: {
    eventEmitter: '0xDb17B211c34240B014ab6d61d4A31FA0C0e20c26',
    dataStore: '0x2F0b22339414ADeD7D5F06f9D604c7fF5b2fe3f6',
    start: '2023-08-24',
  },
  [CHAIN.MEGAETH]: {
    eventEmitter: '0xAf2E131d483cedE068e21a9228aD91E623a989C2',
    dataStore: '0xE43C7B694f6b652a9F4A0f275C008d18758Dce35',
    start: '2026-04-08',
  },
}
const EVENT_LOG_1_TOPIC = '0x137a44067c8961cd7e1d876f4754a5a3a75989b4552f1843fc69c3b372def160'
const POSITION_DECREASE = ethers.keccak256(ethers.toUtf8Bytes('PositionDecrease'))
const EVENT_LOG_1_ABI = 'event EventLog1(address msgSender, string eventName, string indexed eventNameHash, bytes32 indexed topic1, tuple(tuple(tuple(string key, address value)[] items, tuple(string key, address[] value)[] arrayItems) addressItems, tuple(tuple(string key, uint256 value)[] items, tuple(string key, uint256[] value)[] arrayItems) uintItems, tuple(tuple(string key, int256 value)[] items, tuple(string key, int256[] value)[] arrayItems) intItems, tuple(tuple(string key, bool value)[] items, tuple(string key, bool[] value)[] arrayItems) boolItems, tuple(tuple(string key, bytes32 value)[] items, tuple(string key, bytes32[] value)[] arrayItems) bytes32Items, tuple(tuple(string key, bytes value)[] items, tuple(string key, bytes[] value)[] arrayItems) bytesItems, tuple(tuple(string key, string value)[] items, tuple(string key, string[] value)[] arrayItems) stringItems) eventData)'
const ORDER_TYPE_LIQUIDATION = 7n

type KeyValue = { key?: string; value?: any; 0?: string; 1?: any }
const toRecord = (items: KeyValue[]): Record<string, any> =>
  Object.fromEntries(items.map((item) => [item.key ?? item[0], item.value ?? item[1]]))
const uint = (record: Record<string, any>, key: string): bigint => {
  const item = record[key]
  return item == null ? 0n : BigInt(item.toString())
}
const usd30ToNumber = (amount: bigint): number => Number(amount / 10n ** 12n) / 1e18

const fetch = async (options: FetchOptions) => {
  const { eventEmitter } = config[options.chain]
  const dailyCollateralLiquidated = options.createBalances()
  const dailyLiquidationVolume = options.createBalances()

  const logs = await options.getLogs({
    targets: [eventEmitter],
    topics: [EVENT_LOG_1_TOPIC, POSITION_DECREASE],
    eventAbi: EVENT_LOG_1_ABI,
  })

  let collateralUsd30 = 0n
  let volumeUsd30 = 0n

  for (const log of logs) {
    const uints = toRecord((log.eventData ?? log[4]).uintItems.items)
    if (uint(uints, 'orderType') !== ORDER_TYPE_LIQUIDATION) continue

    const price = (uint(uints, 'collateralTokenPrice.min') + uint(uints, 'collateralTokenPrice.max')) / 2n
    collateralUsd30 += uint(uints, 'collateralDeltaAmount') * price
    volumeUsd30 += uint(uints, 'sizeDeltaUsd')
  }

  dailyCollateralLiquidated.addUSDValue(usd30ToNumber(collateralUsd30))
  dailyLiquidationVolume.addUSDValue(usd30ToNumber(volumeUsd30))

  return { dailyCollateralLiquidated, dailyLiquidationVolume }
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: Object.fromEntries(
    Object.entries(config).map(([chain, { start }]) => [chain, { start }])
  ),
  methodology: {
    CollateralLiquidated: 'Total USD value of collateral liquidated in GMX V2 PositionDecrease events with orderType = Liquidation (7), priced using the event collateralTokenPrice.',
    LiquidationVolume: 'Total USD notional position size (sizeDeltaUsd) liquidated in GMX V2 PositionDecrease events with orderType = Liquidation (7).',
  },
}

export default adapter
