import { ChainApi } from '@defillama/sdk'
import { FetchOptions } from '../../adapters/types'

// Controller.Liquidate from crvUSD and LlamaLend (v1 and v2). collateral_received and stablecoin_received are the two halves of the
// user's LLAMMA position (xy[1] collateral, xy[0] borrowed token that soft liquidation had already converted), both taken off the user.
const Liquidate = 'event Liquidate(address indexed liquidator, address indexed user, uint256 collateral_received, uint256 stablecoin_received, uint256 debt)'

export type LlammaMarket = { controller: string; collateral: string; borrowed: string }
type LlammaAmmMarket = LlammaMarket & { amm: string }

type LiquidateLog = {
  blockNumber: number
  transactionHash: string
  args: { liquidator: string; user: string; collateral_received: bigint; stablecoin_received: bigint; debt: bigint }
}
type NewVaultEvent = { id: bigint; collateral_token: string; borrowed_token: string; vault: string; controller: string; amm: string; price_oracle: string; monetary_policy: string }

/**
 * Lists the hard liquidations of each LLAMMA controller in the fetch window.
 * @param excludeTxHashes optional transaction hashes to exclude (e.g. exploit liquidations)
 * @returns one list of Liquidate logs per controller, in the order of controllers
 */
export async function getLlammaLiquidations(options: FetchOptions, controllers: string[], excludeTxHashes: string[] = []): Promise<LiquidateLog[][]> {
  if (!controllers.length) return []

  const excludedTxs = new Set(excludeTxHashes.map((h) => h.toLowerCase()))
  const logs: LiquidateLog[][] = await options.getLogs({ targets: controllers, eventAbi: Liquidate, flatten: false, onlyArgs: false })
  return logs.map((controllerLogs) => controllerLogs.filter(({ transactionHash, args }) =>
    !excludedTxs.has(transactionHash.toLowerCase())
    // liquidate() called by the borrower on their own loan skips the health check, it is a voluntary close, not a liquidation
    && args.liquidator.toLowerCase() !== args.user.toLowerCase()))
}

/**
 * Sums what borrowers lose in the hard liquidations of LlamaLend markets. There is no fixed penalty: the liquidator repays the debt and
 * takes the position, so the borrower loses what the position is worth above the debt.
 * fees/crv-usd counts the same loss in crvUSD at the AMM price, as its markets are approved by the Curve DAO.
 * @param markets controller and AMM address plus the collateral and borrowed token
 * @param excludeTxHashes optional transaction hashes to exclude (e.g. exploit liquidations)
 * @returns what borrowers lost: the collateral left after the debt, and any borrowed token above the debt
 */
export async function getLlammaLiquidationLosses(options: FetchOptions, markets: LlammaAmmMarket[], excludeTxHashes: string[] = []) {
  const losses = options.createBalances()
  const liquidations = await getLlammaLiquidations(options, markets.map((m) => m.controller), excludeTxHashes)
  for (const [i, logs] of liquidations.entries()) {
    if (!logs.length) continue
    const { amm, collateral, borrowed } = markets[i]
    const [collateralDecimals, borrowedDecimals] = await options.api.multiCall({ abi: 'erc20:decimals', calls: [collateral, borrowed] })
    for (const { args, blockNumber } of logs) {
      // the part of the debt that the collateral had to cover, negative when the borrowed token half was already above the debt
      const debtLeft = BigInt(args.debt) - BigInt(args.stablecoin_received)
      // the AMM's own price at that block, as prices move fast during liquidations: borrowed token per collateral token, 18 decimals
      const price = await new ChainApi({ chain: options.chain, block: blockNumber }).call({ target: amm, abi: 'uint256:price_oracle', permitFailure: true })
      // null is a revert. The error of a call without permitFailure does not name the contract
      if (price === null) throw new Error(`llamalend: price_oracle() reverts on AMM ${amm} (${options.chain}), check the market and blacklist its vault`)
      const seized = BigInt(args.collateral_received)
      const seizedValue = seized * BigInt(price) * 10n ** BigInt(borrowedDecimals) / 10n ** (18n + BigInt(collateralDecimals))
      if (seizedValue <= debtLeft) continue // worth less than the debt: nothing left to lose

      // the AMM price only splits the collateral, its USD value comes from DefiLlama prices like any other token
      losses.add(collateral, debtLeft > 0n ? seized - seized * debtLeft / seizedValue : seized)
      if (debtLeft < 0n) losses.add(borrowed, -debtLeft)
    }
  }
  return losses
}

/**
 * Sums hard liquidations across LLAMMA controllers for the fetch window.
 * @param markets controller address plus its collateral and borrowed token
 * @param excludeTxHashes optional transaction hashes to exclude (e.g. exploit liquidations)
 * @returns dailyCollateralLiquidated with both halves of each liquidated position (collateral and borrowed token)
 */
export async function fetchLlammaLiquidations(options: FetchOptions, markets: LlammaMarket[], excludeTxHashes: string[] = []) {
  const dailyCollateralLiquidated = options.createBalances()
  const liquidations = await getLlammaLiquidations(options, markets.map((m) => m.controller), excludeTxHashes)
  liquidations.forEach((logs, i) => {
    const { collateral, borrowed } = markets[i]
    for (const { args } of logs) {
      dailyCollateralLiquidated.add(collateral, args.collateral_received)
      dailyCollateralLiquidated.add(borrowed, args.stablecoin_received)
    }
  })

  return { dailyCollateralLiquidated }
}

const NewVault = 'event NewVault(uint256 indexed id, address indexed collateral_token, address indexed borrowed_token, address vault, address controller, address amm, address price_oracle, address monetary_policy)'

/**
 * Lists LlamaLend one-way lending markets from a factory's NewVault events (v1 and v2 share the event).
 * @param factory factory address, the block to scan from, and optional vault addresses to drop
 * @returns one market per vault that is not blacklisted
 */
export async function getLlamaLendMarkets(options: FetchOptions, factory: { address: string; fromBlock: number; blacklists?: string[] }): Promise<LlammaAmmMarket[]> {
  const vaults: NewVaultEvent[] = await options.getLogs({ target: factory.address, eventAbi: NewVault, fromBlock: factory.fromBlock, cacheInCloud: true })
  const blacklist = new Set((factory.blacklists ?? []).map((a) => a.toLowerCase()))
  return vaults
    .filter((v) => !blacklist.has(v.vault.toLowerCase()))
    .map((v) => ({ controller: v.controller, amm: v.amm, collateral: v.collateral_token, borrowed: v.borrowed_token }))
}
