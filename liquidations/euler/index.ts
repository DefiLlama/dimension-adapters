import { FetchOptions, SimpleAdapter } from '../../adapters/types'
import { CHAIN } from '../../helpers/chains'
import { EulerChainConfigs } from '../../fees/euler/config'
import { getEulerExcludedVaults } from '../../helpers/eulerExclusions'
import { Interface } from 'ethers'

// stalls on this chain
const SKIP_CHAINS = new Set<string>([CHAIN.TAC])

const UINT256_MAX = '0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff'

const Liquidate = 'event Liquidate(address indexed liquidator, address indexed violator, address collateral, uint256 repayAssets, uint256 yieldBalance)'
const LiquidateInterface = new Interface([Liquidate])

const fetch = async (options: FetchOptions) => {
  const dailyCollateralLiquidated = options.createBalances()

  const config = EulerChainConfigs[options.chain]
  if (!config) return { dailyCollateralLiquidated }

  // Get all vaults from the eVault factory
  const vaults: string[] = await options.api.call({
    target: config.eVaultAddress,
    abi: 'function getProxyListSlice(uint256 start, uint256 end) view returns (address[] list)',
    params: [0, UINT256_MAX],
  })
  if (!vaults.length) return { dailyCollateralLiquidated }

  const vaultSet = new Set(vaults.map(v => v.toLowerCase()))

  // Fetch Liquidate events in a single topic-filtered query, then decode only the Euler vault
  // logs. A chain-wide query also returns third-party logs with the same signature (for example
  // 0xbafa52e3 on BSC, which indexes collateral and carries 64 bytes of data), and decoding those
  // against Euler's ABI throws BUFFER_OVERRUN.
  const rawEvents: any[] = await options.getLogs({
    eventAbi: Liquidate,
    noTarget: true,
    entireLog: true,
    parseLog: false,
  })

  const liquidationData: { vault: string; event: any }[] = []
  for (const log of rawEvents) {
    const vault = String(log.address ?? log.source ?? '').toLowerCase()
    if (!vaultSet.has(vault)) continue
    const parsed = LiquidateInterface.parseLog(log)
    if (!parsed) continue
    liquidationData.push({ vault, event: parsed.args })
  }

  if (liquidationData.length === 0) return { dailyCollateralLiquidated }

  // Resolve underlying assets only for collateral vaults that actually had liquidations
  const uniqueCollateralVaults = Array.from(new Set(liquidationData.map(d => d.event.collateral.toLowerCase())))
  const vaultAssetMap: Record<string, string> = {}
  const collateralAssets = await options.api.multiCall({
    calls: uniqueCollateralVaults,
    abi: 'address:asset',
    permitFailure: true,
  })
  for (let i = 0; i < uniqueCollateralVaults.length; i++) {
    if (collateralAssets[i]) vaultAssetMap[uniqueCollateralVaults[i]] = collateralAssets[i]
  }

  // Convert collateral vault shares to underlying assets
  const shareConversions = await options.api.multiCall({
    calls: uniqueCollateralVaults.map(v => ({ target: v, params: [String(1e18)] })),
    abi: 'function convertToAssets(uint256 shares) view returns (uint256)',
    permitFailure: true,
  })

  const conversionMap: Record<string, bigint> = {}
  for (let i = 0; i < uniqueCollateralVaults.length; i++) {
    if (shareConversions[i]) {
      conversionMap[uniqueCollateralVaults[i]] = BigInt(shareConversions[i])
    }
  }

  const excludedVaults = await getEulerExcludedVaults(options)

  for (const { vault, event } of liquidationData) {
    const collateralVault = event.collateral.toLowerCase()
    if (excludedVaults.has(collateralVault)) continue
    const collateralAsset = vaultAssetMap[collateralVault]
    if (collateralAsset) {
      const conversion = conversionMap[collateralVault]
      if (conversion) {
        const assetsSeized = (BigInt(event.yieldBalance) * conversion) / BigInt(1e18)
        dailyCollateralLiquidated.add(collateralAsset, assetsSeized)
      }
    }
  }

  return { dailyCollateralLiquidated }
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  adapter: Object.fromEntries(
    Object.entries(EulerChainConfigs)
      .filter(([chain]) => !SKIP_CHAINS.has(chain))
      .map(([chain, { start }]) => [chain, { fetch, start }])
  ),
  methodology: {
    CollateralLiquidated: 'Total USD value of collateral seized in Euler v2 eVault Liquidate events. Excludes seized shares of vaults whose loans have gone bad, since those shares cannot be withdrawn.',
  },
}

export default adapter
