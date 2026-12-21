import { FetchOptions } from "../adapters/types";
import { ChainApi } from "@defillama/sdk";

// helper for ERC4626-vaults
// https://docs.openzeppelin.com/contracts/4.x/erc4626

const ERC4626Abis: any = {
  asset: 'address:asset',
  decimals: 'uint8:decimals',
  totalAssets: 'uint256:totalAssets',
  totalSupply: 'uint256:totalSupply',
  assetsPerShare: 'function convertToAssets(uint256 shares) view returns (uint256 assets)',
}

interface ERC4626VaultInfo {
  asset: string;
  decimals: number;
  assetDecimals: number;
  totalAssets: bigint;
  totalSupply: bigint;
  assetsPerShare: bigint;
}

// return info of a list of ERC4626 vaults
export async function getERC4626VaultsInfo(usingApi: ChainApi, vaults: Array<string>): Promise<{
  // vault address => ERC4626VaultInfo | null
  [key: string]: ERC4626VaultInfo | null;
}> {
  const vaultInfos: {[key: string]: ERC4626VaultInfo| null} = {}

  const assets: Array<string> = await usingApi.multiCall({
    abi: ERC4626Abis.asset,
    permitFailure: true,
    calls: vaults,
  })
  const decimals: Array<string> = await usingApi.multiCall({
    abi: ERC4626Abis.decimals,
    permitFailure: true,
    calls: vaults,
  })
  const assetsDecimals: Array<string> = await usingApi.multiCall({
    abi: ERC4626Abis.decimals,
    permitFailure: true,
    calls: assets.map(asset => asset ? asset : ''), // filter null
  })
  const totalAssets: Array<string> = await usingApi.multiCall({
    abi: ERC4626Abis.totalAssets,
    permitFailure: true,
    calls: vaults,
  })
  const totalSupplies: Array<string> = await usingApi.multiCall({
    abi: ERC4626Abis.totalSupply,
    permitFailure: true,
    calls: vaults,
  })
  const assetsPerShares: Array<string> = await usingApi.multiCall({
    abi: ERC4626Abis.assetsPerShare,
    permitFailure: true,
    calls: vaults.map(vault => {
      return {
        target: vault,
        params: ['1000000000000000000'],
      }
    }),
  })

  for (let i = 0; i < vaults.length; i++) {
    const vault = vaults[i].toLowerCase()
    const asset = assets[i]

    if (asset) {
      vaultInfos[vault.toLowerCase()] = {
        asset: asset,
        decimals: Number(decimals[i]),
        assetDecimals: Number(assetsDecimals[i]),
        totalAssets: BigInt(totalAssets[i] ? totalAssets[i] : 0),
        totalSupply: BigInt(totalSupplies[i] ? totalSupplies[i] : 0),
        assetsPerShare: BigInt(assetsPerShares[i] ? assetsPerShares[i] : 0),
      }
    } else {
      vaultInfos[vault] = null
    }
  }

  return vaultInfos
}

type VaultYieldOptions = {
  options: FetchOptions,
  vaults: string[],
  assetAbi?: string,
  valueAbi?: string,
  convertAbi?: string,
}

export async function getERC4626VaultsYieldByVault({
  options,
  vaults,
  assetAbi = 'address:asset',
  valueAbi = 'uint256:totalSupply',
  convertAbi = 'function convertToAssets(uint256) view returns (uint256)',
}: VaultYieldOptions): Promise<{ asset: string | null, yieldAmount?: number }[]> {
  if (!vaults.length) return []
  const assets = await options.api.multiCall({ abi: assetAbi, calls: vaults, permitFailure: true })
  const values = await options.api.multiCall({ abi: valueAbi, calls: vaults, permitFailure: true })
  const decimals = await options.api.multiCall({ abi: 'uint8:decimals', calls: vaults, permitFailure: true })

  const active = vaults.flatMap((target, i) => {
    if (!assets[i] || !values[i] || !decimals[i]) return []
    const shareUnit = 10 ** Number(decimals[i])
    return [{ index: i, shareUnit, call: { target, params: [String(shareUnit)] } }]
  })
  const result: { asset: string | null, yieldAmount?: number }[] = assets.map(asset => ({ asset }))
  if (!active.length) return result

  const calls = active.map(({ call }) => call)
  const before = await options.fromApi.multiCall({ abi: convertAbi, calls, permitFailure: true })
  const after = await options.toApi.multiCall({ abi: convertAbi, calls, permitFailure: true })
  active.forEach(({ index, shareUnit }, i) => {
    if (!before[i] || !after[i]) return
    const growth = Number(after[i]) - Number(before[i])
    result[index].yieldAmount = growth * Number(values[index]) / shareUnit
  })
  return result
}

export async function getERC4626VaultsYield(config: VaultYieldOptions) {
  const balances = config.options.createBalances()
  for (const { asset, yieldAmount } of await getERC4626VaultsYieldByVault(config)) {
    if (asset && yieldAmount !== undefined) balances.add(asset, yieldAmount)
  }
  return balances
}
