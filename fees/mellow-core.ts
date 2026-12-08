import { ChainApi } from "@defillama/sdk";
import { FetchOptions, FetchResultV2, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { getERC4626VaultsInfo } from "../helpers/erc4626";
import { getConfig } from "../helpers/cache";
import { METRIC } from "../helpers/metrics";
import ADDRESSES from "../helpers/coreAssets.json";

// Mellow Core: flexible vaults (type core-vault) priced by their own oracle, plus the DVV vault (type dvv-vault, ERC-4626).
// Same vault set as the Mellow Core TVL adapter (projects/mellow-protocol-core).
const abis = {
  shareManager: 'address:shareManager',
  feeManager: 'address:feeManager',
  oracle: 'address:oracle',
  baseAsset: 'function baseAsset(address vault) view returns (address)',
  totalShares: 'uint256:totalShares',
  balanceOf: 'function balanceOf(address) view returns (uint256)',
  subvaults: 'uint256:subvaults',
  subvaultAt: 'function subvaultAt(uint256) view returns (address)',
  getReport: 'function getReport(address asset) view returns (uint224 priceD18, uint32 timestamp, bool isSuspicious)',
  reportHandled: 'event ReportHandled(address indexed asset, uint224 indexed priceD18, uint32 depositTimestamp, uint32 redeemTimestamp, uint256 fees)',
}

// Robinhood Chain and Rootstock (also in the TVL adapter) are left out: the start-of-hour reads need historical state,
// which the public Robinhood RPCs did not serve, and the public Rootstock RPCs refused eth_getLogs.
const chainConfig: Record<string, { chainId: number, start: string }> = {
  [CHAIN.ETHEREUM]: { chainId: 1, start: '2025-09-19' },
  [CHAIN.MONAD]: { chainId: 143, start: '2025-11-21' },
  [CHAIN.MEZO]: { chainId: 31612, start: '2026-02-10' },
}

const E18 = 10n ** 18n

// Shares of a vault held by the subvaults of another Mellow vault. The outer vault's share price
// already carries their yield, so counting them again would double count (as in the TVL adapter).
async function getNestedShares(api: ChainApi, owners: string[], shareTokens: string[], coreVaults: string[], subvaults: string[][]): Promise<bigint[]> {
  const calls: { target: string, params: [string] }[] = []
  const ownerIndex: number[] = []
  owners.forEach((owner, i) => subvaults.forEach((list, j) => {
    if (coreVaults[j] === owner) return
    list.forEach((subvault) => {
      calls.push({ target: shareTokens[i], params: [subvault] })
      ownerIndex.push(i)
    })
  }))
  const balances = await api.multiCall({ calls, abi: abis.balanceOf })
  const nested = owners.map(() => 0n)
  balances.forEach((balance, k) => { nested[ownerIndex[k]] += BigInt(balance) })
  return nested
}

const fetch = async (options: FetchOptions): Promise<FetchResultV2> => {
  const { fromApi, toApi } = options
  const dailyFees = options.createBalances()
  const dailyRevenue = options.createBalances()
  const dailySupplySideRevenue = options.createBalances()

  const vaults = await getConfig('mellow', 'https://api.mellow.finance/v1/vaults')
  if (!Array.isArray(vaults) || vaults.length === 0) throw new Error('mellow vault list is empty')
  const onChain = vaults.filter((vault: any) => vault.chain_id === chainConfig[options.chain].chainId)
  const coreVaultsFromApi = onChain.filter((vault: any) => vault.type === 'core-vault')
  const allCoreVaults: string[] = coreVaultsFromApi.map((vault: any) => vault.address.toLowerCase())
  const dvvVaults: string[] = onChain.filter((vault: any) => vault.type === 'dvv-vault').map((vault: any) => vault.address.toLowerCase())

  // only vaults already deployed at the start of the window; every read after this one must succeed
  const shareManagersOrNull = await fromApi.multiCall({ calls: allCoreVaults, abi: abis.shareManager, permitFailure: true })
  const coreVaults = allCoreVaults.filter((_, i) => shareManagersOrNull[i])
  const shareManagers: string[] = shareManagersOrNull.filter(Boolean)
  const apiBaseTokens: string[] = coreVaultsFromApi.filter((_: any, i: number) => shareManagersOrNull[i]).map((vault: any) => vault.base_token?.address)

  const subvaults: string[][] = await fromApi.fetchList({ lengthAbi: abis.subvaults, itemAbi: abis.subvaultAt, targets: coreVaults, groupedByInput: true })
  // a DVV vault is its own share token
  const nested = await getNestedShares(fromApi, [...coreVaults, ...dvvVaults], [...shareManagers, ...dvvVaults], coreVaults, subvaults)

  // core vaults: the oracle price is shares per unit of the base asset, so a lower price means each share is worth more
  const [feeManagers, oracles, totalShares] = await Promise.all([
    fromApi.multiCall({ calls: coreVaults, abi: abis.feeManager }),
    fromApi.multiCall({ calls: coreVaults, abi: abis.oracle }),
    fromApi.multiCall({ calls: shareManagers, abi: abis.totalShares }),
  ])
  // some vaults have no base asset set in their fee manager (they charge no fees): use the base token Mellow lists for them
  const feeBaseAssets: string[] = await fromApi.multiCall({ calls: coreVaults.map((vault, i) => ({ target: feeManagers[i], params: [vault] })), abi: abis.baseAsset })
  const baseAssets = feeBaseAssets.map((asset, i) => asset !== ADDRESSES.null ? asset : apiBaseTokens[i])
  if (baseAssets.some((asset) => !asset)) throw new Error('mellow-core: vault without a base asset')
  const reportCalls = coreVaults.map((_, i) => ({ target: oracles[i], params: [baseAssets[i]] }))
  const [reportsBefore, reportsAfter] = await Promise.all([
    fromApi.multiCall({ calls: reportCalls, abi: abis.getReport }),
    toApi.multiCall({ calls: reportCalls, abi: abis.getReport }),
  ])
  coreVaults.forEach((_, i) => {
    const priceBefore = BigInt(reportsBefore[i].priceD18)
    const priceAfter = BigInt(reportsAfter[i].priceD18)
    const ownShares = BigInt(totalShares[i]) - nested[i]
    // no report yet, or no gain (losses are not counted as negative fees)
    if (priceBefore === 0n || priceAfter === 0n || priceAfter >= priceBefore || ownShares <= 0n) return
    const yieldInBaseAsset = ownShares * E18 * (priceBefore - priceAfter) / (priceBefore * priceAfter)
    dailyFees.add(baseAssets[i], yieldInBaseAsset, METRIC.ASSETS_YIELDS)
    dailySupplySideRevenue.add(baseAssets[i], yieldInBaseAsset, METRIC.ASSETS_YIELDS)
  })

  // performance + protocol fees, minted to the fee recipient as vault shares at each report on the base asset
  const reportLogs = await options.getLogs({ targets: allCoreVaults, eventAbi: abis.reportHandled })
  reportLogs.forEach(({ asset, priceD18, fees }) => {
    if (BigInt(fees) === 0n) return
    const feesInAsset = BigInt(fees) * E18 / BigInt(priceD18)
    dailyFees.add(asset, feesInAsset, METRIC.PROTOCOL_FEES)
    dailyRevenue.add(asset, feesInAsset, METRIC.PROTOCOL_FEES)
  })

  // DVV vaults (ERC-4626)
  if (dvvVaults.length > 0) {
    const [infoBefore, infoAfter] = await Promise.all([getERC4626VaultsInfo(fromApi, dvvVaults), getERC4626VaultsInfo(toApi, dvvVaults)])
    dvvVaults.forEach((vault, k) => {
      const before = infoBefore[vault]
      const after = infoAfter[vault]
      if (!before || !after) return
      // a failed share-price read comes back as 0: never treat it as a price move
      if (!before.assetsPerShare !== !after.assetsPerShare) throw new Error(`mellow-core: share price missing for ${vault}`)
      const increase = after.assetsPerShare - before.assetsPerShare
      const ownShares = before.totalSupply - nested[coreVaults.length + k]
      if (!before.assetsPerShare || increase <= 0n || ownShares <= 0n) return
      dailyFees.add(before.asset, ownShares * increase / E18, METRIC.ASSETS_YIELDS)
      dailySupplySideRevenue.add(before.asset, ownShares * increase / E18, METRIC.ASSETS_YIELDS)
    })
  }

  return { dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue.clone(), dailySupplySideRevenue }
}

const methodology = {
  Fees: "Yield earned by Mellow Core vault depositors (share price growth reported by each vault's oracle) plus the performance and protocol fees charged by the vaults. Shares a vault holds in another Mellow vault are counted once, in the outer vault.",
  Revenue: "Performance and protocol fees charged by Mellow Core vaults.",
  ProtocolRevenue: "Performance and protocol fees charged by Mellow Core vaults.",
  SupplySideRevenue: "Yield distributed to Mellow Core vault depositors.",
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  methodology,
  breakdownMethodology: {
    Fees: {
      [METRIC.ASSETS_YIELDS]: "Share price growth of Mellow Core vaults, on shares not held by another Mellow vault",
      [METRIC.PROTOCOL_FEES]: "Performance fee on new share price highs plus the time-based protocol fee, minted as vault shares at each oracle report",
    },
    Revenue: {
      [METRIC.PROTOCOL_FEES]: "Performance and protocol fees minted to the fee recipient",
    },
    ProtocolRevenue: {
      [METRIC.PROTOCOL_FEES]: "Performance and protocol fees minted to the fee recipient",
    },
    SupplySideRevenue: {
      [METRIC.ASSETS_YIELDS]: "Yield distributed to depositors",
    },
  },
}

export default adapter
