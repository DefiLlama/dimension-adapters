import { FetchOptions, SimpleAdapter } from '../adapters/types'
import { CHAIN } from '../helpers/chains'
import { METRIC } from '../helpers/metrics'
import { getPositionedLogArgs } from '../helpers/logs'
import { EVENTS, VAULT, usd30 } from '../helpers/zeustrade'

// PositionRouter and PositionManager keep their collateral fee (depositFee) in feeReserves until the admin withdraws it
const POSITION_MANAGERS = ['0xBE341A6683124193926ACd71b69dCDdE3cc37e60', '0x9fFa6a29a80e89354629ACD6567d874c5D2AA096']

const FEE_COLLECTOR_V2 = '0x5223d9586ba97997c3a18655d8af5a2ff1197acf'

// Accounts that swap collected Vault fees into USDC for distribution; their swap fees are not user payments
const FEE_CONVERSION_ACCOUNTS = new Set([
  '0x70cd61ad2ae8d1e304458451dcf59e50786c3a85', // fee key until 2026-11-05
  '0x207fe94ea9b8ed48fe535abe2995de053d393f78', // fee key 2026-11-06 to 2026-11-15
  '0x97cc47cb5cb503b855d75504a200dfddc7d57596', // FeeCollector V1
  FEE_COLLECTOR_V2,
])

const BASIS_POINTS = 10000n
// V2 cutover, before it all Vault fees went to the ZLP distributor: https://basescan.org/tx/0xb156bdabbf9c1c30bc70fbec51245db15814698611a146da04389d11db87fdd7
const FEE_SPLIT_START_BLOCK = 62797653

const LABEL = {
  COLLATERAL_FEES: 'Collateral Fees',
  MARGIN_FEES_TO_LPS: 'Margin Fees To ZLP Holders',
  SWAP_FEES_TO_LPS: 'Swap Fees To ZLP Holders',
  MINT_REDEEM_FEES_TO_LPS: 'Mint/Redeem Fees To ZLP Holders',
  LIQUIDATION_FEES_TO_PROTOCOL: 'Liquidation Fees To Protocol',
  COLLATERAL_FEES_TO_PROTOCOL: 'Collateral Fees To Protocol',
  VAULT_FEES_TO_RISK_RESERVE: 'Vault Fees To Risk Reserve',
  VAULT_FEES_TO_OPERATING_TREASURY: 'Vault Fees To Operating Treasury',
}

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances()
  const dailySupplySideRevenue = options.createBalances()
  const dailyRevenue = options.createBalances()

  let lpBps = BASIS_POINTS
  let riskReserveBps = 0n
  if (await options.getToBlock() >= FEE_SPLIT_START_BLOCK) {
    lpBps = BigInt(await options.toApi.call({ target: FEE_COLLECTOR_V2, abi: 'uint256:lpBps' }))
    const operatingBps = BigInt(await options.toApi.call({ target: FEE_COLLECTOR_V2, abi: 'uint256:operatingBps' }))
    riskReserveBps = BASIS_POINTS - lpBps - operatingBps
  }

  const addVaultFee = (blockNumber: number, token: string, amount: bigint, source: string, lpLabel: string) => {
    dailyFees.add(token, amount.toString(), source)
    if (blockNumber < FEE_SPLIT_START_BLOCK) {
      dailySupplySideRevenue.add(token, amount.toString(), lpLabel)
      return
    }
    const lpShare = amount * lpBps / BASIS_POINTS
    const riskReserveShare = amount * riskReserveBps / BASIS_POINTS
    dailySupplySideRevenue.add(token, lpShare.toString(), lpLabel)
    dailyRevenue.add(token, riskReserveShare.toString(), LABEL.VAULT_FEES_TO_RISK_RESERVE)
    dailyRevenue.add(token, (amount - lpShare - riskReserveShare).toString(), LABEL.VAULT_FEES_TO_OPERATING_TREASURY)
  }

  const marginFees = await getPositionedLogArgs(options, { target: VAULT, eventAbi: EVENTS.collectMarginFees })
  marginFees.forEach((log) => addVaultFee(log.blockNumber, log.token, BigInt(log.feeTokens), METRIC.MARGIN_FEES, LABEL.MARGIN_FEES_TO_LPS))

  const swaps = await getPositionedLogArgs(options, { target: VAULT, eventAbi: EVENTS.swap })
  swaps
    .filter((log) => !FEE_CONVERSION_ACCOUNTS.has(log.account.toLowerCase()))
    .forEach((log) => addVaultFee(log.blockNumber, log.tokenOut, BigInt(log.amountOut) - BigInt(log.amountOutAfterFees), METRIC.SWAP_FEES, LABEL.SWAP_FEES_TO_LPS))

  const mints = await getPositionedLogArgs(options, { target: VAULT, eventAbi: EVENTS.buyUSDG })
  mints.forEach((log) => addVaultFee(log.blockNumber, log.token, BigInt(log.tokenAmount) * BigInt(log.feeBasisPoints) / BASIS_POINTS, METRIC.MINT_REDEEM_FEES, LABEL.MINT_REDEEM_FEES_TO_LPS))

  // SellUSDG tokenAmount is net of the fee
  const redeems = await getPositionedLogArgs(options, { target: VAULT, eventAbi: EVENTS.sellUSDG })
  redeems.forEach((log) => {
    const bps = BigInt(log.feeBasisPoints)
    addVaultFee(log.blockNumber, log.token, BigInt(log.tokenAmount) * bps / (BASIS_POINTS - bps), METRIC.MINT_REDEEM_FEES, LABEL.MINT_REDEEM_FEES_TO_LPS)
  })

  // Private liquidation mode: only ZEUS's whitelisted keeper liquidates and keeps the fee, e.g. https://basescan.org/tx/0x3ac788dd1bcb66e86f581a1e4cf9fad79bdce204110e759ea00f987de9cb8a6b
  const liquidations = await options.getLogs({ target: VAULT, eventAbi: EVENTS.liquidatePosition })
  if (liquidations.length) {
    const liquidationFees = usd30(await options.toApi.call({ target: VAULT, abi: 'uint256:liquidationFeeUsd' })) * liquidations.length
    dailyFees.addUSDValue(liquidationFees, METRIC.LIQUIDATION_FEES)
    dailyRevenue.addUSDValue(liquidationFees, LABEL.LIQUIDATION_FEES_TO_PROTOCOL)
  }

  // Collateral fees accrued = change in feeReserves + amounts withdrawn during the window
  const tokens: string[] = await options.toApi.fetchList({
    target: VAULT,
    lengthAbi: 'uint256:allWhitelistedTokensLength',
    itemAbi: 'function allWhitelistedTokens(uint256) view returns (address)',
  })
  const withdrawals = await options.getLogs({ targets: POSITION_MANAGERS, eventAbi: EVENTS.withdrawFees, onlyArgs: false })
  const withdrawn: Record<string, bigint> = {}
  for (const { address, args } of withdrawals) {
    const key = `${address}:${args.token}`.toLowerCase()
    withdrawn[key] = (withdrawn[key] ?? 0n) + BigInt(args.amount)
  }

  const calls = POSITION_MANAGERS.flatMap((target) => tokens.map((token) => ({ target, params: [token] })))
  const before = await options.fromApi.multiCall({ abi: 'function feeReserves(address) view returns (uint256)', calls })
  const after = await options.toApi.multiCall({ abi: 'function feeReserves(address) view returns (uint256)', calls })
  calls.forEach(({ target, params: [token] }, i) => {
    const accrued = BigInt(after[i]) - BigInt(before[i]) + (withdrawn[`${target}:${token}`.toLowerCase()] ?? 0n)
    if (accrued <= 0n) return
    dailyFees.add(token, accrued.toString(), LABEL.COLLATERAL_FEES)
    dailyRevenue.add(token, accrued.toString(), LABEL.COLLATERAL_FEES_TO_PROTOCOL)
  })

  return {
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailySupplySideRevenue,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
    dailyHoldersRevenue: 0,
  }
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.BASE],
  start: '2026-04-27',
  methodology: {
    Fees: 'Margin fees (position and borrow fees), Vault swap fees, ZLP mint and redeem fees, liquidation fees and PositionRouter and PositionManager collateral fees charged to traders and liquidity providers. Keeper execution fees in ETH are gas refunds and are not counted. Swaps that convert collected fees into USDC are excluded.',
    SupplySideRevenue: 'The adapter attributes 100% of Vault fee accruals to ZLP holders before the V2 cutover and 70% from the cutover onward. USDC settlements can include earlier accruals.',
    Revenue: 'The risk reserve and operating treasury shares of V2 Vault fee accruals, collateral fees accrued by the PositionRouter and PositionManager, and liquidation fees retained in the ZEUS-owned production keeper wallet.',
    ProtocolRevenue: 'The risk reserve and operating treasury shares of V2 Vault fee accruals, collateral fees accrued by the PositionRouter and PositionManager, and liquidation fees retained in the ZEUS-owned production keeper wallet.',
    HoldersRevenue: 'No fees go to ZUS token holders.',
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.MARGIN_FEES]: 'Position and borrow fees in the tokens charged, from CollectMarginFees.feeTokens.',
      [METRIC.SWAP_FEES]: 'Fee of Vault swaps by users, taken from the output token.',
      [METRIC.MINT_REDEEM_FEES]: 'Fee paid when liquidity providers mint or redeem ZLP.',
      [METRIC.LIQUIDATION_FEES]: 'Flat liquidation fee per liquidated position.',
      [LABEL.COLLATERAL_FEES]: 'PositionRouter and PositionManager fee on collateral added without a matching size increase, measured as the change in feeReserves plus WithdrawFees amounts during the same window.',
    },
    UserFees: {
      [METRIC.MARGIN_FEES]: 'Position and borrow fees paid by traders.',
      [METRIC.SWAP_FEES]: 'Swap fees paid by users.',
      [METRIC.MINT_REDEEM_FEES]: 'Mint and redeem fees paid by liquidity providers.',
      [METRIC.LIQUIDATION_FEES]: 'Liquidation fees paid from the collateral of liquidated traders.',
      [LABEL.COLLATERAL_FEES]: 'Collateral fees paid by traders.',
    },
    SupplySideRevenue: {
      [LABEL.MARGIN_FEES_TO_LPS]: '100% of margin fees before the cutover and 70% from the cutover onward.',
      [LABEL.SWAP_FEES_TO_LPS]: '100% of user swap fees before the cutover and 70% from the cutover onward.',
      [LABEL.MINT_REDEEM_FEES_TO_LPS]: '100% of mint and redeem fees before the cutover and 70% from the cutover onward.',
    },
    Revenue: {
      [LABEL.LIQUIDATION_FEES_TO_PROTOCOL]: 'ZEUS retains the fixed liquidation fee in its own production liquidator wallet and pays gas separately.',
      [LABEL.COLLATERAL_FEES_TO_PROTOCOL]: 'Collateral fees stay in the PositionRouter and PositionManager until the admin Safe withdraws them.',
      [LABEL.VAULT_FEES_TO_RISK_RESERVE]: '10% of margin, user swap, mint and redeem fees from the V2 cutover.',
      [LABEL.VAULT_FEES_TO_OPERATING_TREASURY]: 'The remaining 20% of Vault fees from the V2 cutover, including rounding remainders.',
    },
    ProtocolRevenue: {
      [LABEL.LIQUIDATION_FEES_TO_PROTOCOL]: 'ZEUS retains the fixed liquidation fee in its own production liquidator wallet and pays gas separately.',
      [LABEL.COLLATERAL_FEES_TO_PROTOCOL]: 'Collateral fees stay in the PositionRouter and PositionManager until the admin Safe withdraws them.',
      [LABEL.VAULT_FEES_TO_RISK_RESERVE]: '10% of margin, user swap, mint and redeem fees from the V2 cutover.',
      [LABEL.VAULT_FEES_TO_OPERATING_TREASURY]: 'The remaining 20% of Vault fees from the V2 cutover, including rounding remainders.',
    },
  },
}

export default adapter
