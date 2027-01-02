import ADDRESSES from './coreAssets.json'
import { BaseAdapter, FetchOptions, FetchV2, IJSON, SimpleAdapter } from "../adapters/types";
import { createFactoryExports } from "../factory/registry";
import { CHAIN } from "./chains";
import { addTokensReceived, nullAddress } from "./token";
import { METRIC } from "./metrics";

export const METRICS = {
  GasCompensation: 'Gas Compensation',
  RedemptionFee: 'Redemption Fees',
  BorrowFees: 'Borrow Fees',
  BorrowInterestToStabilityPools: 'Borrow Interest To Stability Pools',
  RedemptionFeeToBorrowers: 'Redemtion Fee To Borrowers',
  LiquidationProfit: 'Liquidation Profit',
  ProtocolIncentivizedLiquidity: 'Protocol Incentivized Liquidity',
}

export const getLiquityV2LogAdapter: any = ({
  collateralRegistry,
  stableTokenAbi = 'address:boldToken', // default to stableCoin
  stabilityPoolRatio,
  revenueRatio,
  exploitBlockRanges,
  pricePerWholeCollateral,
}: LiquityV2Config): FetchV2 => {
  const fetch: FetchV2 = async (fetchOptions) => {
    const { createBalances, getLogs, api } = fetchOptions

    const dailyFees = createBalances()
    const dailyRevenue = createBalances()
    const dailySupplySideRevenue = createBalances()

    const troves = await api.fetchList({ lengthAbi: 'totalCollaterals', itemAbi: 'getTroveManager', target: collateralRegistry })
    const activePools = await api.multiCall({ abi: 'address:activePool', calls: troves })
    const stableCoin = await api.call({ abi: stableTokenAbi, target: collateralRegistry })
    const tokens = await api.multiCall({ abi: 'address:collToken', calls: activePools })
    let interestRouters = await api.multiCall({ abi: 'address:interestRouter', calls: activePools, permitFailure: true })
    let nullInterestRouterFound = interestRouters.some(i => !i)
    if (nullInterestRouterFound) {
      api.log('sometimes interestRouter is found in address registry, trying to fetch from there')
      const addressesRegistries = await api.multiCall({ abi: 'address:addressesRegistry', calls: activePools })
      interestRouters = await api.multiCall({ abi: 'address:interestRouter', calls: addressesRegistries, })
    }
    const stabilityPools = await api.multiCall({ abi: 'address:stabilityPool', calls: activePools })
    interestRouters = [...new Set(interestRouters.map(i => i.toLowerCase()))]

    const borrowInterest = await addTokensReceived({ options: fetchOptions, targets: stabilityPools.concat(interestRouters), tokens: [stableCoin], fromAdddesses: [nullAddress] })

    // Exploit txs inside exploitBlockRanges borrowed the stablecoin through a trove opened and closed in the
    // same tx (a flash trove). Drop their upfront fee (minted to the stability pool and interest router in
    // that tx) and every redemption/liquidation fee emitted in the same tx. Flash troves outside the ranges
    // pay a real upfront fee and stay counted.
    const exploitTxs = new Set<string>()
    for (const [rangeFromBlock, rangeToBlock] of exploitBlockRanges ?? []) {
      const fromBlock = Math.max(await fetchOptions.getFromBlock(), rangeFromBlock)
      const toBlock = Math.min(await fetchOptions.getToBlock(), rangeToBlock)
      if (fromBlock > toBlock) continue
      const troveOperationLogs = await getLogs({ targets: troves, eventAbi: TroveOperationEvent, fromBlock, toBlock, flatten: false, onlyArgs: false })
      const opsByTx: Record<string, any[]> = {}
      troveOperationLogs.forEach((logs, i) => {
        logs.forEach((log: any) => {
          const txHash = log.transactionHash.toLowerCase()
          if (!opsByTx[txHash]) opsByTx[txHash] = []
          // troveIds are only unique within a branch, so key them by trove manager
          opsByTx[txHash].push({ ...log.args, troveKey: `${i}:${log.args._troveId}` })
        })
      })
      for (const [txHash, ops] of Object.entries(opsByTx)) {
        const closed = new Set(ops.filter(op => Number(op._operation) === TROVE_OP_CLOSE).map(op => op.troveKey))
        const flashOpens = ops.filter(op => TROVE_OP_OPENS.includes(Number(op._operation)) && closed.has(op.troveKey))
        if (!flashOpens.length) continue
        exploitTxs.add(txHash)
        flashOpens.forEach(op => borrowInterest.subtractToken(stableCoin, op._debtIncreaseFromUpfrontFee))
      }
    }

    dailyFees.add(borrowInterest, METRIC.BORROW_INTEREST)

    // share of borrow interest to stability pools
    dailySupplySideRevenue.add(borrowInterest.clone(stabilityPoolRatio), METRICS.BorrowInterestToStabilityPools)

    // share of borrow interest to Protocol Incentivized Liquidity
    if (revenueRatio && revenueRatio > 0) {
      dailyRevenue.add(borrowInterest.clone(revenueRatio), METRICS.ProtocolIncentivizedLiquidity)
    }

    const redemptionLogs = await getLogs({
      targets: troves,
      eventAbi: 'event RedemptionFeePaidToTrove(uint256 indexed _troveId, uint256 _ETHFee)',
      flatten: false,
      onlyArgs: false,
    })
    const liquidationLogs = await getLogs({
      targets: troves,
      eventAbi: 'event Liquidation(uint256 _debtOffsetBySP, uint256 _debtRedistributed, uint256 _boldGasCompensation, uint256 _collGasCompensation, uint256 _collSentToSP, uint256 _collRedistributed, uint256 _collSurplus, uint256 _L_ETH, uint256 _L_boldDebt, uint256 _price)',
      flatten: false,
      onlyArgs: false,
    })
    const argsOutsideExploitTxs = (logs: any[]) => logs.filter((log: any) => !exploitTxs.has(log.transactionHash.toLowerCase())).map((log: any) => log.args)

    redemptionLogs.forEach((logs, i) => {
      const collateralToken = tokens[i]
      argsOutsideExploitTxs(logs).forEach((log: any) => {
        dailyFees.add(collateralToken, log._ETHFee, METRICS.RedemptionFee)

        // v2 redemption fees are distributed to borrowers
        dailySupplySideRevenue.add(collateralToken, log._ETHFee, METRICS.RedemptionFeeToBorrowers)
      })
    })

    const priceDecimals = pricePerWholeCollateral ? await api.multiCall({ abi: 'erc20:decimals', calls: tokens }) : tokens.map(() => 18)
    liquidationLogs.forEach((logs, i) => {
      const collateralToken = tokens[i]
      argsOutsideExploitTxs(logs).forEach((log: any) => {
        dailyFees.add(collateralToken, log._collGasCompensation, METRICS.GasCompensation)
        dailySupplySideRevenue.add(collateralToken, log._collGasCompensation, METRICS.GasCompensation)
        // despite its name, _boldGasCompensation is the wrapped gas token deposit of the liquidated trove
        dailyFees.addGasToken(log._boldGasCompensation, METRICS.GasCompensation)
        dailySupplySideRevenue.addGasToken(log._boldGasCompensation, METRICS.GasCompensation)

        // collateral taken by the stability pool and by the other troves, minus the debt it cleared; like the contract, this uses the event's oracle price and counts the debt at $1
        const collateralValue = (BigInt(log._collSentToSP) + BigInt(log._collRedistributed)) * BigInt(log._price) / 10n ** BigInt(priceDecimals[i])
        const debtCleared = BigInt(log._debtOffsetBySP) + BigInt(log._debtRedistributed)
        // a wrong price scale is off by 1e10 or more, and would otherwise read as a loss and be skipped
        if (collateralValue * 10n ** 9n < debtCleared) throw new Error(`wrong price scale for collateral ${collateralToken}`)
        const liquidationProfitUsd = Number(collateralValue - debtCleared) / 1e18
        if (liquidationProfitUsd > 0) {
          dailyFees.addUSDValue(liquidationProfitUsd, METRICS.LiquidationProfit)
          dailySupplySideRevenue.addUSDValue(liquidationProfitUsd, METRICS.LiquidationProfit)
        }
      })
    })

    return { dailyFees, dailyRevenue, dailySupplySideRevenue }
  }
  return fetch
}

type LiquityV2Config = {
  collateralRegistry: string,
  stableTokenAbi?: string,

  // borrow interests are share to stability pool and Protocol Incentivized Liquidity
  stabilityPoolRatio?: number;
  revenueRatio?: number;
  start?: string;
  exploitBlockRanges?: [number, number][]; // inclusive, one per known exploit; flash-trove txs in them are excluded
  pricePerWholeCollateral?: boolean; // oracle price is per whole collateral token; by default it is scaled so that amount * price / 1e18 has 18 decimals
}

const TroveOperationEvent = 'event TroveOperation(uint256 indexed _troveId, uint8 _operation, uint256 _annualInterestRate, uint256 _debtIncreaseFromRedist, uint256 _debtIncreaseFromUpfrontFee, int256 _debtChangeFromOperation, uint256 _collIncreaseFromRedist, int256 _collChangeFromOperation)'
// Operation enum in Liquity V2 ITroveEvents: openTrove = 0, closeTrove = 1, openTroveAndJoinBatch = 7
const TROVE_OP_OPENS = [0, 7]
const TROVE_OP_CLOSE = 1


export const defaultV2methodology = {
  Fees: 'Total interest, redemption fees paid by borrowers, liquidation gas compensations and liquidation profit',
  Revenue: 'Share of borrow interest to protocol if any',
  SupplySideRevenue: 'Share of interest to stability pools takers, redemption fees paid by borrowers, liquidation gas compensations to liquidators, and liquidation profit to stability pool depositors and to the borrowers any remainder is redistributed to',
}

export const defaultV2BreakdownMethodology = {
  Fees: {
    [METRIC.BORROW_INTEREST]: 'Borrow interests paid by borrowers.',
    [METRICS.RedemptionFee]: 'Redemption fees paid by borrowers.',
    [METRICS.GasCompensation]: 'Gas compensations paid to liquidator when trigger liquidations.',
    [METRICS.LiquidationProfit]: 'Collateral seized from liquidated troves less the debt it cleared, at the oracle price used by the liquidation and with the debt at $1. A liquidation worth less than its debt counts as 0.',
  },
  Revenue: {
    [METRICS.ProtocolIncentivizedLiquidity]: 'Share of borrow interests paid by borrowers.',
  },
  SupplySideRevenue: {
    [METRICS.BorrowInterestToStabilityPools]: 'Share of borrow interest to stability pools stakers.',
    [METRICS.RedemptionFeeToBorrowers]: 'All redemtion fees are distributed to borrowers.',
    [METRICS.GasCompensation]: 'Gas compensations paid to liquidator when trigger liquidations.',
    [METRICS.LiquidationProfit]: 'Collateral seized from liquidated troves less the debt it cleared, going to stability pool depositors and to the borrowers any remainder is redistributed to.',
  },
}

export function liquityV2Exports(config: IJSON<LiquityV2Config>) {
  const exportObject: BaseAdapter = {}
  Object.entries(config).map(([chain, chainConfig]) => {
    exportObject[chain] = {
      fetch: getLiquityV2LogAdapter(chainConfig),
      start: chainConfig.start,
    }
  })
  return { adapter: exportObject, version: 2, methodology: defaultV2methodology, breakdownMethodology: defaultV2BreakdownMethodology, pullHourly: true, } as SimpleAdapter
}

const RedemptionEvent = 'event Redemption(uint _attemptedLUSDAmount, uint _actualLUSDAmount, uint _ETHSent, uint _ETHFee)'
const BorrowingEvent = 'event LUSDBorrowingFeePaid(address indexed _borrower, uint _LUSDFee)'
const LiquidationEvent = 'event Liquidation(uint _liquidatedDebt, uint _liquidatedColl, uint _collGasCompensation, uint _LUSDGasCompensation)'

type LiquityV1Config = {
  start?: string;
  troveManager: string
  stableCoin: string
  stableCoinAtPar?: boolean
  holderRevenuePercentage?: number
  protocolRevenuePercentage?: number
  redemptionEvent?: string
  borrowingEvent?: string

  // if collateralCoin was not given, use gas token
  collateralCoin?: string
}



export const getLiquityV1LogAdapter: any = (config: LiquityV1Config): FetchV2 => {
  const fetch: FetchV2 = async (fetchOptions) => {
    const { createBalances, getLogs, api } = fetchOptions
    const dailyFees = createBalances()
    const dailyRevenue = createBalances()
    const dailySupplySideRevenue = createBalances()
    const dailyProtocolRevenue = createBalances()
    const dailyHoldersRevenue = createBalances()

    const protocolRevenueratio = config.protocolRevenuePercentage ? config.protocolRevenuePercentage / 100 : 0
    const holdersRevenueRatio = config.holderRevenuePercentage ? config.holderRevenuePercentage / 100 : 0
    const revenueRatio = protocolRevenueratio + holdersRevenueRatio

    const redemptionEvent = config.redemptionEvent || RedemptionEvent
    const borrowingEvent = config.borrowingEvent || BorrowingEvent

    const addStable = (balances: ReturnType<FetchOptions['createBalances']>, amount: bigint, label?: string) => {
      if (config.stableCoinAtPar) balances.addUSDValue(Number(amount) / 1e18, label)
      else balances.add(config.stableCoin, amount, label)
    }

    // Get brrower operator contract
    const borrowerOperator = await api.call({ abi: 'address:borrowerOperationsAddress', target: config.troveManager })

    // redemptions fees
    const redemptionLogs = await getLogs({
      target: config.troveManager,
      eventAbi: redemptionEvent,
    })

    // liquidations logs 
    const liquidationLogs = await getLogs({
      target: config.troveManager,
      eventAbi: LiquidationEvent,
    })

    // event LUSDBorrowingFeePaid(address indexed _borrower, uint _LUSDFee);
    const borrowingLogs = await getLogs({
      target: borrowerOperator,
      eventAbi: borrowingEvent,
    })

    // get _ETHFee from event - redemption fees are holders revenue
    redemptionLogs.forEach((logs) => {
      if (config.collateralCoin) {
        dailyFees.addToken(config.collateralCoin, BigInt(logs['_ETHFee']), METRICS.RedemptionFee)
        dailyRevenue.addToken(config.collateralCoin, BigInt(logs['_ETHFee']) * BigInt(revenueRatio), METRICS.RedemptionFee)
        dailyProtocolRevenue.addToken(config.collateralCoin, BigInt(logs['_ETHFee'] * BigInt(protocolRevenueratio)), METRICS.RedemptionFee)
        dailyHoldersRevenue.addToken(config.collateralCoin, BigInt(logs['_ETHFee'] * BigInt(holdersRevenueRatio)), METRICS.RedemptionFee)
      } else {
        dailyFees.addGasToken(BigInt(logs['_ETHFee']), METRICS.RedemptionFee)
        dailyRevenue.addGasToken(BigInt(logs['_ETHFee']) * BigInt(revenueRatio), METRICS.RedemptionFee)
        dailyProtocolRevenue.addGasToken(BigInt(logs['_ETHFee'] * BigInt(protocolRevenueratio)), METRICS.RedemptionFee)
        dailyHoldersRevenue.addGasToken(BigInt(logs['_ETHFee'] * BigInt(holdersRevenueRatio)), METRICS.RedemptionFee)
      }
    })

    // get _LUSDFee from event - borrow fees are revenue
    borrowingLogs.forEach((logs) => {
      addStable(dailyFees, BigInt(logs['_LUSDFee']), METRICS.BorrowFees)
      addStable(dailyRevenue, BigInt(logs['_LUSDFee']) * BigInt(revenueRatio), METRICS.BorrowFees)
      addStable(dailyProtocolRevenue, BigInt(logs['_LUSDFee']) * BigInt(protocolRevenueratio), METRICS.BorrowFees)
      addStable(dailyHoldersRevenue, BigInt(logs['_LUSDFee']) * BigInt(holdersRevenueRatio), METRICS.BorrowFees)
    })

    // get _LUSDGasCompensation from event - gas compensations are supplySideRevenue
    liquidationLogs.forEach((logs) => {
      addStable(dailyFees, BigInt(logs['_LUSDGasCompensation']), METRICS.GasCompensation)
      addStable(dailySupplySideRevenue, BigInt(logs['_LUSDGasCompensation']), METRICS.GasCompensation)

      if (config.collateralCoin) {
        dailyFees.addToken(config.collateralCoin, BigInt(logs['_collGasCompensation']), METRICS.GasCompensation)
        dailySupplySideRevenue.addToken(config.collateralCoin, BigInt(logs['_collGasCompensation']), METRICS.GasCompensation)
      } else {
        dailyFees.addGasToken(BigInt(logs['_collGasCompensation']), METRICS.GasCompensation)
        dailySupplySideRevenue.addGasToken(BigInt(logs['_collGasCompensation']), METRICS.GasCompensation)
      }
    })

    // count liquidation gain to supplyside: collateral seized from liquidated troves minus the debt it
    // cleared. Net the two in USD so a day where the debt is worth more than the collateral cannot push
    // the stablecoin balance negative (the validator rejects negative per-token values).
    const liquidationGain = createBalances()
    const liquidationLoss = createBalances()
    liquidationLogs.forEach((logs) => {
      if (config.collateralCoin) liquidationGain.add(config.collateralCoin, BigInt(logs['_liquidatedColl']))
      else liquidationGain.addGasToken(BigInt(logs['_liquidatedColl']))
      addStable(liquidationLoss, BigInt(logs['_liquidatedDebt']))
    })
    const liquidationLossUsd = await liquidationLoss.getUSDValue()
    if (liquidationLogs.length && !liquidationLossUsd) throw new Error(`no price for ${config.stableCoin}`)
    const liquidationProfitUsd = (await liquidationGain.getUSDValue()) - liquidationLossUsd
    if (liquidationProfitUsd > 0) {
      dailyFees.addUSDValue(liquidationProfitUsd, METRICS.LiquidationProfit)
      dailySupplySideRevenue.addUSDValue(liquidationProfitUsd, METRICS.LiquidationProfit)
    }

    return {
      dailyFees,
      dailyRevenue,
      dailySupplySideRevenue,
      dailyProtocolRevenue,
      dailyHoldersRevenue,
    }
  }
  return fetch
}

const defaultV1methodology = {
  Fees: 'Total one-time borrow fees, redemption fees paid by borrowers, liquidation gas compensations and liquidation profits.',
  Revenue: 'Share of borrow and redemption fees distributed to the protocol and/or token holders.',
  HoldersRevenue: 'Share of borrow and redemption fees distributed to stability pool depositors and protocol token stakers.',
  SupplySideRevenue: 'Liquidation gas compensations, and the profit on collateral seized in liquidations, which goes to stability pool depositors and to the borrowers any remainder is redistributed to.',
  ProtocolRevenue: 'Share of borrow and redemption fees going to the protocol.',
}

export const defaultV1BreakdownMethodology = {
  Fees: {
    [METRICS.BorrowFees]: 'One-time borrow fees paid by borrowers.',
    [METRICS.RedemptionFee]: 'Redemption fees paid by borrowers.',
    [METRICS.GasCompensation]: 'Gas compensations paid to liquidators when trigger liquidations.',
    [METRICS.LiquidationProfit]: 'Collateral seized from liquidated troves less the debt it cleared, priced on the day of the liquidation.',
  },
  Revenue: {
    [METRICS.BorrowFees]: 'Share of one-time borrow fees paid by borrowers.',
    [METRICS.RedemptionFee]: 'Share of redemption fees paid by borrowers.',
  },
  HoldersRevenue: {
    [METRICS.BorrowFees]: 'Share of one-time borrow fees paid by borrowers, distributed to stability pool depositors and protocol token stakers.',
    [METRICS.RedemptionFee]: 'Share of redemption fees paid by borrowers, distributed to stability pool depositors and protocol token stakers.',
  },
  ProtocolRevenue: {
    [METRICS.BorrowFees]: 'Share of one-time borrow fees paid by borrowers, going to the protocol.',
    [METRICS.RedemptionFee]: 'Share of redemption fees paid by borrowers, going to the protocol.',
  },
  SupplySideRevenue: {
    [METRICS.GasCompensation]: 'Gas compensations paid to liquidators when trigger liquidations.',
    [METRICS.LiquidationProfit]: 'Collateral seized from liquidated troves less the debt it cleared, going to stability pool depositors and to the borrowers any remainder is redistributed to.',
  },
}

export function liquityV1Exports(config: IJSON<LiquityV1Config>, overrides?: Partial<SimpleAdapter>) {
  const exportObject: BaseAdapter = {}
  Object.entries(config).map(([chain, chainConfig]) => {
    exportObject[chain] = {
      fetch: getLiquityV1LogAdapter(chainConfig),
      start: chainConfig.start,
    }
  })
  return {
    pullHourly: true,
    version: 2,
    adapter: exportObject,
    methodology: defaultV1methodology,
    breakdownMethodology: defaultV1BreakdownMethodology,
    ...overrides,
  } as SimpleAdapter
}


const v2ExportsConfig = {
  felix: {
    [CHAIN.HYPERLIQUID]: { collateralRegistry: '0x9De1e57049c475736289Cb006212F3E1DCe4711B', stableTokenAbi: "address:feUSDToken", stabilityPoolRatio: 1, start: '2025-03-14' }
  },
  mustang: {
    [CHAIN.SAGA]: { collateralRegistry: '0xF39bdCfB55374dDb0948a28af00b6474A566Ac22', stabilityPoolRatio: 1, start: '2025-11-28' }
  },
  nerite: {
    [CHAIN.ARBITRUM]: { collateralRegistry: '0x7f7fbc2711c0d6e8ef757dbb82038032dd168e68', stabilityPoolRatio: 1, start: '2025-07-11' }
  },
  "orki-finance": {
    [CHAIN.SWELLCHAIN]: { collateralRegistry: '0xce9f80a0dcd51fb3dd4f0d6bec3afdcaea10c912', stabilityPoolRatio: 1, start: '2025-05-13' }
  },
  "quill-fi": {
    [CHAIN.SCROLL]: { collateralRegistry: '0xcc4f29f9d1b03c8e77fc0057a120e2c370d6863d', stabilityPoolRatio: 1, start: '2025-01-23' }
  },
  "defi-dollar-cdp": {
    [CHAIN.ETHEREUM]: { collateralRegistry: '0x1ec9287465ef04a7486779e81370c15624c939e8', stabilityPoolRatio: 1, start: '2025-07-04' }
  },
  "ebisu-ebusd": {
    [CHAIN.ETHEREUM]: { collateralRegistry: '0x5e159fAC2D137F7B83A12B9F30ac6aB2ba6d45E7', stabilityPoolRatio: 0.25, revenueRatio: 0.75, start: '2025-06-05' },
    [CHAIN.PLASMA]: { collateralRegistry: '0x602096a2f43b43d11dcb3713702dda963c45adc6', stabilityPoolRatio: 0.25, revenueRatio: 0.75, start: '2025-10-15' },
  },
  "enosys-loans": {
    [CHAIN.FLARE]: { collateralRegistry: '0x9474206bc035D03d142264fd9913d1D51246d3AC', stabilityPoolRatio: 1, start: '2025-12-09', pricePerWholeCollateral: true }
  },
  "base-dollar": {
    [CHAIN.BASE]: { collateralRegistry: '0x7551ebfc8340b7f91874942be9c653733d4fb04f', stabilityPoolRatio: 0.25, revenueRatio: 0.75, start: '2026-08-01' }
  },
}

const v1Entries: Record<string, any> = {
  "threshold-thusd": {
    [CHAIN.ETHEREUM]: {
      troveManager: '0xfC7d41A684b7dB7c817A9dDd028f9A31c2F6f893',
      redemptionEvent: 'event Redemption(uint256 _attemptedTHUSDAmount, uint256 _actualTHUSDAmount, uint256 _collateralSent, uint256 _ETHFee)',
      borrowingEvent: 'event THUSDBorrowingFeePaid(address indexed _borrower, uint256 _LUSDFee)',
      stableCoin: '0xCFC5bD99915aAa815401C5a41A927aB7a38d29cf',
      stableCoinAtPar: true, // thUSD trades too rarely to be priced; valued at its $1 redemption par
      collateralCoin: ADDRESSES.ethereum.tBTC, // tBTC
      protocolRevenuePercentage: 100,
    },
  },
  "teddy-cash": {
    [CHAIN.AVAX]: {
      troveManager: '0xd22b04395705144Fd12AfFD854248427A2776194',
      stableCoin: '0x4fbf0429599460D327BD5F55625E30E4fC066095',
    },
  },
  liquity: {
    [CHAIN.ETHEREUM]: {
      start: '2021-04-06',
      troveManager: '0xA39739EF8b0231DbFA0DcdA07d7e29faAbCf4bb2',
      stableCoin: ADDRESSES.ethereum.LUSD,
      holderRevenuePercentage: 100,
      protocolRevenuePercentage: 0,
    },
  },
  "liquidloans-io": {
    [CHAIN.PULSECHAIN]: {
      troveManager: '0xD79bfb86fA06e8782b401bC0197d92563602D2Ab',
      redemptionEvent: 'event Redemption(uint256 _attemptedUSDLAmount, uint256 _actualUSDLAmount, uint256 _PLSSent, uint256 _ETHFee)',
      borrowingEvent: 'event USDLBorrowingFeePaid(address indexed _borrower, uint256 _LUSDFee)',
      stableCoin: '0x0deed1486bc52aa0d3e6f8849cec5add6598a162',
      holderRevenuePercentage: 100,
    },
  },
  "orby-network": {
    [CHAIN.CRONOS]: {
      troveManager: '0x7a47cf15a1fcbad09c66077d1d021430eed7ac65',
      redemptionEvent: 'event Redemption(uint256 _attemptedUSCAmount, uint256 _actualUSCAmount, uint256 _CollSent, uint256 _ETHFee)',
      borrowingEvent: 'event USCBorrowingFeePaid(address indexed _borrower, uint _LUSDFee)',
      stableCoin: '0xD42E078ceA2bE8D03cd9dFEcC1f0d28915Edea78',
      collateralCoin: '0x7a7c9db510ab29a2fc362a4c34260becb5ce3446', // CDCETH
      holderRevenuePercentage: 100,
    },
  },
  "powercity-earn-protocols": {
    [CHAIN.PULSECHAIN]: {
      troveManager: '0x118b7CF595F6476a18538EAF4Fbecbf594338B39',
      stableCoin: '0xeb6b7932da20c6d7b3a899d5887d86dfb09a6408',
      collateralCoin: ADDRESSES.pulse.PLSX, // PLSX
      holderRevenuePercentage: 100,
    },
  },
  "powercity-flex-protocols": {
    [CHAIN.PULSECHAIN]: {
      troveManager: '0xC2D0720721d48cE85e20Dc9E01B8449D7eDd14CE',
      stableCoin: '0x1fe0319440a672526916c232eaee4808254bdb00',
      collateralCoin: ADDRESSES.pulse.HEX, // HEX
      holderRevenuePercentage: 100,
    },
  },
  'money-protocol': {
    chainConfig: {
      [CHAIN.ROOTSTOCK]: {
        troveManager: '0xb6A3E678219D9119Ae3B65AC501638b986b5038b',
        stableCoin: '0x1fe2F558E2120C4BdF4217248d2940043a8E1208',
        holderRevenuePercentage: 100,
      },
    },
    start: '2025-12-13',
  },
  "sable-finance": {
    [CHAIN.BSC]: {
      troveManager: '0xEC035081376ce975Ba9EAF28dFeC7c7A4c483B85',
      redemptionEvent: 'event Redemption(uint256 _attemptedUSDSAmount, uint256 _actualUSDSAmount, uint256 _BNBSent, uint256 _ETHFee)',
      stableCoin: '0x0c6Ed1E73BA73B8441868538E210ebD5DD240FA0',
      holderRevenuePercentage: 100,
    },
  },
  bookusd: {
    [CHAIN.BSC]: {
      troveManager: '0xFe5D0aBb0C4Addbb57186133b6FDb7E1FAD1aC15',
      stableCoin: '0xc28957E946AC244612BcB205C899844Cbbcb093D',
      holderRevenuePercentage: 100,
      collateralCoin: '0xc9ad421f96579ace066ec188a7bba472fb83017f',
    },
  },
}

// Define all protocols
const protocols = {} as any;
Object.entries(v2ExportsConfig).forEach(([protocolName, config]) => {
  protocols[protocolName] = liquityV2Exports(config)
})
Object.entries(v1Entries).forEach(([protocolName, entry]: [string, any]) => {
  if (entry.chainConfig) {
    const { chainConfig, ...overrides } = entry
    protocols[protocolName] = liquityV1Exports(chainConfig, overrides)
  } else {
    protocols[protocolName] = liquityV1Exports(entry)
  }
})

export const { protocolList, getAdapter } = createFactoryExports(protocols);

// Liquidations
// V1 TroveManager: _liquidatedColl excludes the gas compensation and the recovery-mode surplus returned to the borrower,
// so collateral seized = _liquidatedColl + _collGasCompensation
// V2 TroveManager: trove collateral = gas compensation + sent to SP + redistributed + surplus (claimable by the borrower),
// so collateral seized = _collGasCompensation + _collSentToSP + _collRedistributed
const liquidationsMethodology = {
  CollateralLiquidated: 'Collateral seized from liquidated troves (sent to the stability pool, redistributed to other troves, and paid as gas compensation), excluding any surplus returned to the borrower, from TroveManager Liquidation events.',
}

function liquityV1LiquidationsExports(config: IJSON<LiquityV1Config>, overrides?: Partial<SimpleAdapter>) {
  const exportObject: BaseAdapter = {}
  Object.entries(config).forEach(([chain, chainConfig]) => {
    exportObject[chain] = {
      fetch: async (options: FetchOptions) => {
        const dailyCollateralLiquidated = options.createBalances()
        const logs = await options.getLogs({ target: chainConfig.troveManager, eventAbi: LiquidationEvent })
        logs.forEach((log: any) => {
          const seized = BigInt(log._liquidatedColl) + BigInt(log._collGasCompensation)
          if (chainConfig.collateralCoin) dailyCollateralLiquidated.add(chainConfig.collateralCoin, seized)
          else dailyCollateralLiquidated.addGasToken(seized)
        })
        return { dailyCollateralLiquidated }
      },
      start: chainConfig.start,
    }
  })
  return { adapter: exportObject, version: 2, pullHourly: true, start: overrides?.start, methodology: liquidationsMethodology } as SimpleAdapter
}

const getLiquityV2LiquidationsFetch = (collateralRegistries: { address: string, fromTimestamp?: number }[]) => async (options: FetchOptions) => {
  const dailyCollateralLiquidated = options.createBalances()
  for (const { address, fromTimestamp } of collateralRegistries) {
    if (fromTimestamp && options.startTimestamp < fromTimestamp) continue
    const troves = await options.api.fetchList({ lengthAbi: 'totalCollaterals', itemAbi: 'getTroveManager', target: address })
    const logs = await options.getLogs({
      targets: troves,
      eventAbi: 'event Liquidation(uint256 _debtOffsetBySP, uint256 _debtRedistributed, uint256 _boldGasCompensation, uint256 _collGasCompensation, uint256 _collSentToSP, uint256 _collRedistributed, uint256 _collSurplus, uint256 _L_ETH, uint256 _L_boldDebt, uint256 _price)',
      flatten: false,
    })
    const branchesWithLogs = troves.map((_: string, i: number) => i).filter((i: number) => logs[i].length)
    if (!branchesWithLogs.length) continue
    const tokens = await options.api.multiCall({ abi: 'function getToken(uint256) view returns (address)', target: address, calls: branchesWithLogs })
    branchesWithLogs.forEach((branch: number, j: number) => {
      logs[branch].forEach((log: any) => {
        dailyCollateralLiquidated.add(tokens[j], BigInt(log._collGasCompensation) + BigInt(log._collSentToSP) + BigInt(log._collRedistributed))
      })
    })
  }
  return { dailyCollateralLiquidated }
}

function liquityV2LiquidationsExports(config: IJSON<{ collateralRegistries: { address: string, fromTimestamp?: number }[], start?: string }>) {
  const exportObject: BaseAdapter = {}
  Object.entries(config).forEach(([chain, { collateralRegistries, start }]) => {
    exportObject[chain] = { fetch: getLiquityV2LiquidationsFetch(collateralRegistries), start }
  })
  return { adapter: exportObject, version: 2, pullHourly: true, methodology: liquidationsMethodology } as SimpleAdapter
}

const liquidationProtocols = {} as any;
Object.entries(v2ExportsConfig).forEach(([protocolName, config]) => {
  const chains: IJSON<{ collateralRegistries: { address: string }[], start?: string }> = {}
  Object.entries(config).forEach(([chain, { collateralRegistry, start }]: [string, any]) => {
    chains[chain] = { collateralRegistries: [{ address: collateralRegistry }], start }
  })
  liquidationProtocols[protocolName] = liquityV2LiquidationsExports(chains)
})
// fees/liquity-v2.ts: original deployment plus the redeployment live from 2025-05-18
liquidationProtocols['liquity-v2'] = liquityV2LiquidationsExports({
  [CHAIN.ETHEREUM]: {
    collateralRegistries: [{ address: '0xd99dE73b95236F69A559117ECD6F519Af780F3f7' }, { address: '0xf949982b91c8c61e952b3ba942cbbfaef5386684', fromTimestamp: 1747526400 }],
    start: '2025-01-24',
  },
})
Object.entries(v1Entries).forEach(([protocolName, entry]: [string, any]) => {
  if (entry.chainConfig) {
    const { chainConfig, ...overrides } = entry
    liquidationProtocols[protocolName] = liquityV1LiquidationsExports(chainConfig, overrides)
  } else {
    liquidationProtocols[protocolName] = liquityV1LiquidationsExports(entry)
  }
})

export const liquidations = createFactoryExports(liquidationProtocols);
