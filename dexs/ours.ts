import type { FetchOptions, SimpleAdapter } from '../adapters/types'
import { CHAIN } from '../helpers/chains'
import { formatUnits } from 'ethers'
import { amount, emitter, standardEvents } from '../helpers/ours'

const change = '(bytes32,address,bool,uint8 orderType,uint256,uint256,uint256,uint256,uint256 sizeDeltaUsd,uint256,int256,int256,int256,uint256)'

// GMX Order.OrderType.Liquidation. Keeper liquidations are not trader volume.
const liquidation = 7n

async function fetch(options: FetchOptions) {
  const dailyVolume = options.createBalances()
  let volume = 0n
  for (const name of ['PositionIncrease', 'PositionDecrease']) {
    const compact = await options.getLogs({
      target: emitter,
      eventAbi: `event Mp${name}(bytes32 indexed orderKey,address indexed account,address indexed market,${change} data)`,
    })
    for (const log of compact) {
      if (BigInt(log.data.orderType) !== liquidation) volume += BigInt(log.data.sizeDeltaUsd)
    }
    for (const log of await standardEvents(options, name)) {
      const data = log.args.eventData
      if (amount(data, 'orderType') !== liquidation) volume += amount(data, 'sizeDeltaUsd')
    }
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
  methodology: { Volume: 'Executed increases and decreases of perpetual positions, counting each trader-side USD size change once and excluding liquidations.' },
}
export default adapter
