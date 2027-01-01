import { BaseAdapter, FetchOptions, SimpleAdapter } from '../../adapters/types'
import { indexer } from '@defillama/sdk'
import AaveAbis from './abi'
import { CHAIN } from '../chains'

// RPCs that reject eth_getLogs over wide block ranges
const MAX_BLOCK_RANGE: Record<string, number> = {
  [CHAIN.ETHERLINK]: 450, // node.mainnet.etherlink.com caps eth_getLogs at 500 blocks; the sdk pads each chunk by 10 blocks per side
}

export function aaveLiquidationsExport(
  config: { [chain: string]: { pools: string[]; start?: string; excludeTxHashes?: string[] } },
  { pullHourly = true, ...otherRootOptions }: {
    pullHourly?: boolean
    [key: string]: any
  } = {},
): SimpleAdapter {
  const exportObject: BaseAdapter = {}

  Object.entries(config).forEach(([chain, { pools, start, excludeTxHashes = [] }]) => {
    const excludedTxs = new Set(excludeTxHashes.map((txHash) => txHash.toLowerCase()))
    exportObject[chain] = {
      fetch: async (options: FetchOptions) => {
        const dailyCollateralLiquidated = options.createBalances()

        if (pools.length) {
          const poolSet = new Set(pools.map((p) => p.toLowerCase()))
          const useTopicScan = !indexer.isIndexerEnabled(chain) && pools.length > 1
          const logs: any[] = useTopicScan
            ? (await options.getLogs({
                noTarget: true,
                eventAbi: AaveAbis.LiquidationEvent,
                maxBlockRange: MAX_BLOCK_RANGE[chain],
                onlyArgs: false,
                allowParseFailure: true, // other contracts' same-topic logs with a different layout must not fail the scan
              })).filter((log: any) => poolSet.has(String(log.address).toLowerCase()))
            : await options.getLogs({
                targets: pools,
                eventAbi: AaveAbis.LiquidationEvent,
                maxBlockRange: MAX_BLOCK_RANGE[chain],
                onlyArgs: false,
              })
          for (const log of logs) {
            if (excludedTxs.has(log.transactionHash.toLowerCase())) continue
            dailyCollateralLiquidated.add(log.args.collateralAsset, log.args.liquidatedCollateralAmount)
          }
        }

        return { dailyCollateralLiquidated }
      },
      start,
    }
  })

  return {
    ...otherRootOptions,
    version: 2,
    pullHourly,
    adapter: exportObject,
    methodology: {
      CollateralLiquidated: 'Total USD value of collateral seized in LiquidationCall events.',
    },
  } as SimpleAdapter
}
