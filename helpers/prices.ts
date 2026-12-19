import { Balances } from '@defillama/sdk'
import coreAssets from './coreAssets.json'

const coreAssetCache: Record<string, Set<string>> = {}

export function isCoreAsset(chain: string, address: string): boolean {
  if (!coreAssetCache[chain])
    coreAssetCache[chain] = new Set(Object.values((coreAssets as any)[chain] ?? {}).map((a: any) => a.toLowerCase()))
  return coreAssetCache[chain].has(address.toLowerCase())
}

export function addTokenBalance({ balances, token, amount, label, tokenPriceAlias }: { balances: Balances, token: string, amount: any, label?: string, tokenPriceAlias?: Record<string, string> }) {
  const alias = tokenPriceAlias?.[String(token).toLowerCase()]
  if (alias) balances.addTokenVannila(alias, amount, label)
  else balances.add(token, amount, label)
}

export function addOneToken({ chain, balances, token0, amount0, token1, amount1, label, tokenPriceAlias }: { balances: Balances, chain?: string, token0: string, amount0: any, token1: string, amount1: any, label?: string, tokenPriceAlias?: Record<string, string> }): any {
  if (!chain) chain = balances.chain
  
  amount0 = normalize(amount0)
  amount1 = normalize(amount1)
  if (isCoreAsset(chain, token0)) {
    addTokenBalance({ balances, token: token0, amount: amount0, label, tokenPriceAlias })
    return { token: token0, amount: amount0 }
  } else {
    addTokenBalance({ balances, token: token1, amount: amount1, label, tokenPriceAlias })
    return { token: token1, amount: amount1 }
  }

  function normalize(amount: any) {
    amount = Number(amount)
    return amount < 0 ? amount * -1 : amount
  }
}
