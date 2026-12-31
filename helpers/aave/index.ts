import { BaseAdapter, FetchOptions, SimpleAdapter } from "../../adapters/types";
import * as sdk from "@defillama/sdk";
import AaveAbis from './abi';
import {decodeReserveConfig} from "./helper";
import { METRIC } from '../../helpers/metrics';
import { CHAIN } from '../../helpers/chains';
import { createFactoryExports } from '../../factory/registry';
import { cache } from "@defillama/sdk";
import { collectNamedSymbols, parseStuckReserveSymbols } from '../insolventMarkets';
import ADDRESSES from '../coreAssets.json';

export interface AaveLendingPoolConfig {
  version: 1 | 2 | 3;
  lendingPoolProxy: string;
  dataProvider: string;
  dataProvider2?: string;
  ignoreLiquidation?: boolean;
  ignoreFlashloan?: boolean;

  // read getReserveNormalizedIncome instead of the stored liquidityIndex, which freezes while a reserve is paused or idle
  useNormalizedIncome?: boolean;

  // Events from these transactions are not fees. Only for an incident whose logs are not
  // fees someone paid (AGENTS.md: exploit fees are excluded, not whitelisted). A fixed list
  // of past transaction hashes, so any day replays the same way. Drops LiquidationCall and
  // FlashLoan from the listed transactions, and takes the supplier share of those flashloan
  // premiums back out of the liquidity-index interest, which is where Aave credits it.
  // Requires identifiable positive LP index jumps after an earlier same-transaction update;
  // exclusions with a zero LP share or custom repayment callbacks need separate handling.
  excludeTxHashes?: Array<string>;

  // Reserves stuck at 100% utilization at the max borrow rate with nobody repaying: from `from` (UTC day)
  // their liquidity index growth is unpaid bad debt, not fees, so their interest is skipped.
  stuckReserves?: Array<{ reserve: string, from: string, reason: string }>;

  // GHO on aave
  selfLoanAssets?: {
    // address => symbol
    [key: string]: string;
  },

  // Reserves partly supplied by Aave DAO accounts (e.g. a GHO facilitator that mints GHO and supplies it
  // to the pool). Their share of the supplier interest (scaled aToken balance / scaled aToken supply at
  // the window start) is protocol revenue, not supply side. The rest of the reserve is booked as usual.
  // With `wrapper`, the suppliers hold shares of that ERC-4626 wrapper of the aToken (e.g. a GHO Stability
  // Module holding waEthUSDC) and their share is the wrapper's scaled aToken share times their share of the
  // wrapper supply. `start` (unix seconds) skips windows before the suppliers held anything.
  daoSupplierAssets?: {
    // reserve address => symbol used in the label, the reserve's aToken and the DAO-owned supplier addresses
    [key: string]: { symbol: string, aToken: string, suppliers: Array<string>, wrapper?: string, start?: number };
  },

  // Reserves partly supplied by accounts whose interest another listing of the same parent already books as
  // its own fees. Their share of the supplier interest (same formula as daoSupplierAssets) is left out of
  // Fees and SupplySideRevenue; the reserve factor is booked as usual. `start` (unix seconds) is the first
  // window to leave out.
  excludedSupplierAssets?: {
    // reserve address => the reserve's aToken and the supplier addresses
    [key: string]: { aToken: string, suppliers: Array<string>, start?: number };
  },
}

export interface AaveAdapterExportConfig {
  start?: string;
  deadFrom?: string;
  pools: Array<AaveLendingPoolConfig>;
}

// PercentageMath uses 4 decimals: https://etherscan.io/address/0x02d84abd89ee9db409572f19b6e1596c301f3c81#code#F17#L15
const PercentageMathDecimals = 1e4;

// https://etherscan.io/address/0x02d84abd89ee9db409572f19b6e1596c301f3c81#code#F16#L16
const LiquidityIndexDecimals = BigInt(1e27);

function excludedTxSet(pool: AaveLendingPoolConfig): Set<string> | null {
  if (!pool.excludeTxHashes?.length) return null
  return new Set(pool.excludeTxHashes.map((txHash) => txHash.toLowerCase()))
}

function stuckReserveSet(pool: AaveLendingPoolConfig, options: FetchOptions): Set<string> {
  return new Set((pool.stuckReserves ?? [])
    .filter(({ from }) => options.startTimestamp >= Date.parse(from) / 1000)
    .map(({ reserve }) => reserve.toLowerCase()))
}

const SECONDS_PER_YEAR = 365 * 24 * 60 * 60;
const MAX_REASONABLE_SUPPLY_APR = 10; // 1000% APR
const HIGH_RESERVE_FACTOR = 0.99;
const FULL_UTILIZATION = 0.99;
const MAX_READ_BLOCK_DRIFT_SECONDS = 60 * 60; // a block lookup can land a few minutes late, more on chains with sparse blocks; a read at the chain head is hours or more later

export { parseStuckReserveSymbols };

// Share of the supplier interest of a reserve earned by the given suppliers, pro rata to their scaled
// aToken balance at the window start. Throws when a read fails rather than booking it as supply side.
async function getDaoSupplierInterest(options: FetchOptions, aTokenAddress: string, suppliers: Array<string>, supplySideInterestAccrued: bigint, wrapper?: string): Promise<bigint> {
  const scaledTotalSupply = BigInt(await options.fromApi.call({ target: aTokenAddress, abi: 'uint256:scaledTotalSupply' }))
  if (scaledTotalSupply === 0n) return 0n
  const scaledBalances: Array<string> = await options.fromApi.multiCall({
    target: aTokenAddress,
    abi: 'function scaledBalanceOf(address user) view returns (uint256)',
    calls: wrapper ? [wrapper] : suppliers,
  })
  const daoScaledBalance = scaledBalances.reduce((sum, balance) => sum + BigInt(balance), 0n)
  if (!wrapper) return supplySideInterestAccrued * daoScaledBalance / scaledTotalSupply

  const wrapperSupply = BigInt(await options.fromApi.call({ target: wrapper, abi: 'erc20:totalSupply' }))
  if (wrapperSupply === 0n) return 0n
  const shares: Array<string> = await options.fromApi.multiCall({ target: wrapper, abi: 'erc20:balanceOf', calls: suppliers })
  const daoShares = shares.reduce((sum, balance) => sum + BigInt(balance), 0n)
  return supplySideInterestAccrued * daoScaledBalance * daoShares / (scaledTotalSupply * wrapperSupply)
}

// Aave uses the e-mode category bonus when the borrower is in e-mode and the collateral is in that category
async function getEModeLiquidationBonuses(pool: AaveLendingPoolConfig, options: FetchOptions, liquidationEvents: Array<any>, reserveEModeCategories: { [reserve: string]: number }) {
  const target = pool.lendingPoolProxy
  const users = [...new Set(liquidationEvents.map((event: any) => sdk.util.normalizeAddress(event.user)))]
  // forks without e-mode revert here and keep the reserve bonus
  const modes = await options.api.multiCall({ abi: AaveAbis.getUserEMode, target, calls: users, permitFailure: true })
  const userEMode: { [user: string]: number } = {}
  users.forEach((user, i) => { userEMode[user] = Number(modes[i] ?? 0) })

  const bonuses: { [key: string]: number } = {}
  const categoryIds = [...new Set(Object.values(userEMode).filter(Boolean))]
  if (!categoryIds.length) return bonuses

  const categories = await options.api.multiCall({ abi: AaveAbis.getEModeCategoryData, target, calls: categoryIds, permitFailure: true })
  // the collateral bitmap exists from v3.2, earlier versions keep the category in the reserve config
  const bitmaps = await options.api.multiCall({ abi: AaveAbis.getEModeCategoryCollateralBitmap, target, calls: categoryIds, permitFailure: true })
  const collaterals = [...new Set(liquidationEvents.map((event: any) => sdk.util.normalizeAddress(event.collateralAsset)))]
  const reserveIds: { [reserve: string]: number } = {}
  if (bitmaps.some((bitmap: any) => bitmap != null)) {
    const reserveData = await options.api.multiCall({ abi: AaveAbis.getPoolReserveData, target, calls: collaterals, permitFailure: true })
    collaterals.forEach((asset, i) => { if (reserveData[i]) reserveIds[asset] = Number(reserveData[i].id) })
  }

  for (const event of liquidationEvents) {
    const user = sdk.util.normalizeAddress(event.user)
    const collateral = sdk.util.normalizeAddress(event.collateralAsset)
    const i = categoryIds.indexOf(userEMode[user])
    if (i < 0 || !categories[i]) continue
    const inCategory = bitmaps[i] != null
      ? reserveIds[collateral] !== undefined && ((BigInt(bitmaps[i]) >> BigInt(reserveIds[collateral])) & 1n) === 1n
      : reserveEModeCategories[collateral] === userEMode[user]
    if (inCategory) bonuses[`${user}:${collateral}`] = Number(categories[i].liquidationBonus)
  }
  return bonuses
}

export async function getPoolFees(pool: AaveLendingPoolConfig, options: FetchOptions, balances: {
  dailyFees: sdk.Balances,
  dailySupplySideRevenue: sdk.Balances,
  dailyProtocolRevenue: sdk.Balances,
}, skipReserveSymbols?: Array<string>) {
  // get reserve (token) list which are supported by the lending pool
  const reservesList: Array<string> = await options.fromApi.call({
    target: pool.lendingPoolProxy,
    abi: pool.version === 1 ? AaveAbis.getReserves : AaveAbis.getReservesList,
    permitFailure: true,
  })

  // in this case the market is not exists yet
  if (!reservesList || reservesList.length == 0) {
    return;
  }

  // Resolve the stuck-reserve symbols the cache names for this pool into reserve
  // indexes, so only those reserves are dropped instead of the whole pool.
  //
  // Deliberately fails closed: if any named symbol cannot be matched to a
  // reserve on this pool, we skip the entire pool, which is exactly what the
  // caller did before this existed. So the worst case is the previous
  // behaviour, never a stuck reserve slipping into the totals.
  let skipReserveIndexes = new Set<number>()
  if (skipReserveSymbols?.length && reservesList?.length) {
    const symbols: Array<string | null> = await options.fromApi.multiCall({
      abi: 'string:symbol',
      calls: reservesList,
      permitFailure: true,
    })
    const wanted = new Set(skipReserveSymbols.map(symbol => symbol.trim().toLowerCase()))
    const matched = new Set<string>()
    symbols.forEach((symbol, index) => {
      const normalised = typeof symbol === 'string' ? symbol.trim().toLowerCase() : ''
      if (normalised && wanted.has(normalised)) {
        skipReserveIndexes.add(index)
        matched.add(normalised)
      }
    })
    if (matched.size !== wanted.size) {
      // The cache names reserves as they are now. On a past day a named reserve may not be listed
      // on the pool yet, or may have had another symbol, so look the unmatched symbols up on the
      // pool as it is now and go by address: a reserve that is in this window's list is dropped,
      // one that is not in it yet has nothing to drop. A symbol the pool does not have now
      // either still skips the whole pool.
      const unmatched = new Set([...wanted].filter(symbol => !matched.has(symbol)))
      const currentApi = new sdk.ChainApi({ chain: options.chain })
      const currentReservesList: Array<string> = await currentApi.call({
        target: pool.lendingPoolProxy,
        abi: pool.version === 1 ? AaveAbis.getReserves : AaveAbis.getReservesList,
        permitFailure: true,
      }) ?? []
      const currentSymbols: Array<string | null> = await currentApi.multiCall({
        abi: 'string:symbol',
        calls: currentReservesList,
        permitFailure: true,
      })
      const reserveIndexes = new Map(reservesList.map((reserve, index) => [reserve.toLowerCase(), index]))
      currentSymbols.forEach((symbol, index) => {
        const normalised = typeof symbol === 'string' ? symbol.trim().toLowerCase() : ''
        if (!normalised || !unmatched.has(normalised)) return
        matched.add(normalised)
        const reserveIndex = reserveIndexes.get(currentReservesList[index].toLowerCase())
        if (reserveIndex !== undefined) skipReserveIndexes.add(reserveIndex)
      })
    }
    if (matched.size !== wanted.size) {
      const unmatched = [...wanted].filter(symbol => !matched.has(symbol))
      sdk.log(`aave: ${options.chain} ${pool.lendingPoolProxy} could not match stuck reserve symbol(s) ${unmatched.join(', ')}, skipping the whole pool`)
      return
    }
  }

  // get reserve configs
  const reserveConfigs = pool.version === 1 ? [] : await options.fromApi.multiCall({
    abi: AaveAbis.getReserveConfiguration,
    target: pool.dataProvider,
    calls: reservesList,
    permitFailure: true,
  })

  // get reserves factors
  const reserveFactors: Array<number> = pool.version === 1
    ? reservesList.map(_ => 0)
    : reserveConfigs.map((config: any) => config ? Number(config.reserveFactor) : 0)

  // count fees by growth liquidity index
  const reserveDataBefore = await options.fromApi.multiCall({
    abi: pool.version === 1 ? AaveAbis.getReserveDataV1 : pool.version === 2 ? AaveAbis.getReserveDataV2 : AaveAbis.getReserveDataV3,
    target: pool.dataProvider,
    calls: reservesList,
    permitFailure: true,
  })
  const reserveDataAfter = await options.toApi.multiCall({
    abi: pool.version === 1 ? AaveAbis.getReserveDataV1 : pool.version === 2 ? AaveAbis.getReserveDataV2 : AaveAbis.getReserveDataV3,
    target: pool.dataProvider,
    calls: reservesList,
    permitFailure: true,
  })

  // a reserve updated after the block it was read at means the rpc answered at the chain head (defillama-sdk#306)
  const throwIfReadAtHead = (reserveData: Array<any>, readTimestamp: number) => {
    const lastUpdate = Math.max(...reserveData.map(data => Number(data?.lastUpdateTimestamp ?? 0)))
    if (lastUpdate > readTimestamp + MAX_READ_BLOCK_DRIFT_SECONDS)
      throw new Error(`aave: reserve data of ${pool.lendingPoolProxy} on ${options.chain} read for ${readTimestamp} was updated at ${lastUpdate}`)
  }
  throwIfReadAtHead(reserveDataBefore, options.fromTimestamp)
  throwIfReadAtHead(reserveDataAfter, options.toTimestamp)

  const normalizedIncomeBefore: Array<string> | null = pool.useNormalizedIncome
    ? await options.fromApi.multiCall({ abi: AaveAbis.getReserveNormalizedIncome, target: pool.lendingPoolProxy, calls: reservesList })
    : null
  const normalizedIncomeAfter: Array<string> | null = pool.useNormalizedIncome
    ? await options.toApi.multiCall({ abi: AaveAbis.getReserveNormalizedIncome, target: pool.lendingPoolProxy, calls: reservesList })
    : null

  const highReserveFactorIndexes = pool.version === 1 ? [] : reserveFactors
    .map((reserveFactor, reserveIndex) => ({ reserveFactor: reserveFactor / PercentageMathDecimals, reserveIndex }))
    .filter(({ reserveFactor }) => reserveFactor >= HIGH_RESERVE_FACTOR && reserveFactor < 1)
    .map(({ reserveIndex }) => reserveIndex)
  const normalizedVariableDebtIndexes = new Map<number, { before: bigint, after: bigint }>()
  if (highReserveFactorIndexes.length > 0) {
    const calls = highReserveFactorIndexes.map(reserveIndex => reservesList[reserveIndex])
    const before = await options.fromApi.multiCall({ abi: AaveAbis.getReserveNormalizedVariableDebt, target: pool.lendingPoolProxy, calls })
    const after = await options.toApi.multiCall({ abi: AaveAbis.getReserveNormalizedVariableDebt, target: pool.lendingPoolProxy, calls })
    highReserveFactorIndexes.forEach((reserveIndex, i) => {
      normalizedVariableDebtIndexes.set(reserveIndex, { before: BigInt(before[i]), after: BigInt(after[i]) })
    })
  }

  const excludedTxHashes = excludedTxSet(pool)
  // Remove premium index jumps on the same opening-supply basis as the interest below.
  const excludedLiquidityIndexGrowth = new Map<string, bigint>()
  let includedFlashloanEvents: Array<any> | null = null
  if (excludedTxHashes && !pool.ignoreFlashloan) {
    const flashloanLogs: Array<any> = await options.getLogs({
      target: pool.lendingPoolProxy,
      eventAbi: AaveAbis.FlashloanEvent,
      onlyArgs: false,
    })
    let excludedFlashloans = flashloanLogs.filter(log => excludedTxHashes.has(String(log.transactionHash).toLowerCase()) && BigInt(log.args.premium) > 0n)
    includedFlashloanEvents = flashloanLogs.filter(log => !excludedTxHashes.has(String(log.transactionHash).toLowerCase())).map(log => log.args)
    if (excludedFlashloans.length) {
      // fromApi reads post-state at the opening block, whose premiums are already in its index.
      const openingBlock = await options.getFromBlock()
      excludedFlashloans = excludedFlashloans.filter(log => Number(log.blockNumber) > openingBlock)
    }
    if (excludedFlashloans.length) {
      const reserveUpdates: Array<any> = await options.getLogs({
        target: pool.lendingPoolProxy,
        eventAbi: 'event ReserveDataUpdated(address indexed reserve,uint256 liquidityRate,uint256 stableBorrowRate,uint256 variableBorrowRate,uint256 liquidityIndex,uint256 variableBorrowIndex)',
        onlyArgs: false,
      })
      const updates = new Map<string, { previous?: any, current: any, used: boolean }>()
      const events = [...reserveUpdates, ...excludedFlashloans]
        .sort((a, b) => Number(a.blockNumber) - Number(b.blockNumber) || Number(a.logIndex ?? a.index) - Number(b.logIndex ?? b.index))
      for (const event of events) {
        if (event.args.reserve) {
          const asset = String(event.args.reserve).toLowerCase()
          updates.set(asset, { previous: updates.get(asset)?.current, current: event, used: false })
          continue
        }
        const asset = String(event.args.asset).toLowerCase()
        const pair = updates.get(asset)
        // FlashLoanLogic updates the reserve before emitting FlashLoan. An earlier update in
        // the same transaction has already accrued ordinary interest; no time elapses between
        // those updates, so their index difference is only the repayment premium.
        // Require that evidence rather than guessing when a configured incident differs.
        if (!pair || pair.used || pair.previous?.transactionHash !== event.transactionHash || pair.current.transactionHash !== event.transactionHash)
          throw new Error(`aave: cannot isolate excluded flashloan index growth for ${event.transactionHash} ${asset}`)
        const growth = BigInt(pair.current.args.liquidityIndex) - BigInt(pair.previous.args.liquidityIndex)
        if (growth <= 0n) throw new Error(`aave: cannot isolate positive excluded flashloan index growth for ${event.transactionHash} ${asset}`)
        excludedLiquidityIndexGrowth.set(asset, (excludedLiquidityIndexGrowth.get(asset) ?? 0n) + growth)
        pair.used = true
      }
    }
  }

  const stuckReserves = stuckReserveSet(pool, options)

  // all calculations use BigInt because aave math has 27 decimals
  for (let reserveIndex = 0; reserveIndex < reservesList.length; reserveIndex++) {
    if (skipReserveIndexes.has(reserveIndex)) continue
    if (stuckReserves.has(reservesList[reserveIndex].toLowerCase())) continue
    if (!reserveDataBefore[reserveIndex] || !reserveDataAfter[reserveIndex]) continue
    if (pool.version !== 1 && !reserveConfigs[reserveIndex]) continue

    let totalLiquidity = BigInt(0)
    let totalVariableDebt = BigInt(0)
    if (pool.version === 1) {
      totalLiquidity = BigInt(reserveDataBefore[reserveIndex].totalLiquidity)
    } else if (pool.version === 2) {
      // = available + borrowed
      totalLiquidity = BigInt(reserveDataBefore[reserveIndex].availableLiquidity)
        + BigInt(reserveDataBefore[reserveIndex].totalStableDebt)
        + BigInt(reserveDataBefore[reserveIndex].totalVariableDebt)
      totalVariableDebt = BigInt(reserveDataBefore[reserveIndex].totalVariableDebt)
    } else {
      totalLiquidity = BigInt(reserveDataBefore[reserveIndex].totalAToken)
      totalVariableDebt = BigInt(reserveDataBefore[reserveIndex].totalVariableDebt)
    }

    const token = reservesList[reserveIndex].toLowerCase()
    const reserveFactor = reserveFactors[reserveIndex] / PercentageMathDecimals

    if (pool.selfLoanAssets && pool.selfLoanAssets[token]) {
      // self-loan assets, no supply-side revenue
      const symbol = pool.selfLoanAssets[token]
      const reserveVariableBorrowIndexBefore = BigInt(reserveDataBefore[reserveIndex].variableBorrowIndex)
      const reserveVariableBorrowIndexAfter = BigInt(reserveDataAfter[reserveIndex].variableBorrowIndex)
      const growthVariableBorrowIndex = reserveVariableBorrowIndexAfter - reserveVariableBorrowIndexBefore
      const interestAccrued = totalVariableDebt * growthVariableBorrowIndex / reserveVariableBorrowIndexBefore

      balances.dailyFees.add(token, interestAccrued, `${METRIC.BORROW_INTEREST} ${symbol}`)
      balances.dailySupplySideRevenue.add(token, 0, `${METRIC.BORROW_INTEREST} ${symbol}`)
      balances.dailyProtocolRevenue.add(token, interestAccrued, `${METRIC.BORROW_INTEREST} ${symbol}`)
    } else if (reserveFactor >= 1) {
      // 100% reserve factor is used to deprecate/freeze reserves (e.g. superlend's insolvent reserves).
      // The borrow index keeps growing on bad debt that will never be repaid and the treasury aTokens
      // minted against it are unbacked, so any interest here is phantom. Skip it entirely.
      continue
    } else if (pool.version !== 1 && reserveFactor >= HIGH_RESERVE_FACTOR) {
      // Reserves frozen with a reserve factor just under 100% (aave v2 uses 99.99%) leave suppliers
      // almost nothing, so backing interest out of the liquidity index divides by (1 - reserveFactor)
      // and multiplies any liquidity index growth by up to 10,000x. Read the interest off the debt instead.

      const totalDebt = BigInt(reserveDataBefore[reserveIndex].totalStableDebt) + totalVariableDebt
      if (totalLiquidity === 0n || Number(totalDebt) / Number(totalLiquidity) >= FULL_UTILIZATION) continue

      const { before: reserveVariableBorrowIndexBefore, after: reserveVariableBorrowIndexAfter } = normalizedVariableDebtIndexes.get(reserveIndex)!
      const growthVariableBorrowIndex = reserveVariableBorrowIndexAfter - reserveVariableBorrowIndexBefore
      if (growthVariableBorrowIndex <= 0n || reserveVariableBorrowIndexBefore === 0n) continue

      const interestAccrued = Number(totalVariableDebt * growthVariableBorrowIndex / reserveVariableBorrowIndexBefore)
      const revenueAccrued = interestAccrued * reserveFactor

      balances.dailyFees.add(token, interestAccrued, METRIC.BORROW_INTEREST)
      balances.dailySupplySideRevenue.add(token, interestAccrued - revenueAccrued, METRIC.BORROW_INTEREST)
      balances.dailyProtocolRevenue.add(token, revenueAccrued, METRIC.BORROW_INTEREST)
    } else {
      // normal reserves
      const reserveLiquidityIndexBefore = BigInt(normalizedIncomeBefore?.[reserveIndex] ?? reserveDataBefore[reserveIndex].liquidityIndex)
      const reserveLiquidityIndexAfter = BigInt(normalizedIncomeAfter?.[reserveIndex] ?? reserveDataAfter[reserveIndex].liquidityIndex)
      const growthLiquidityIndex = reserveLiquidityIndexAfter - reserveLiquidityIndexBefore - (excludedLiquidityIndexGrowth.get(token) ?? 0n)
      if (excludedLiquidityIndexGrowth.has(token) && growthLiquidityIndex < 0n) throw new Error(`aave: excluded index growth exceeds window growth for ${token}`)

      const windowSeconds = options.toTimestamp - options.fromTimestamp

      // The stored liquidityIndex only moves when the reserve is touched, so the growth we read spans the
      // time between the two lastUpdateTimestamps, not the run window. Annualize over that span, otherwise
      // an hourly window in which an idle reserve catches up on days of interest looks like a 1000%+ APR
      // and the sanity guard below drops real interest (hourly runs undercounted lendle by ~40%).
      const accrualSeconds = normalizedIncomeBefore
        ? windowSeconds
        : Number(reserveDataAfter[reserveIndex].lastUpdateTimestamp ?? 0) - Number(reserveDataBefore[reserveIndex].lastUpdateTimestamp ?? 0)
      const annualizeSeconds = accrualSeconds > 0 ? accrualSeconds : windowSeconds

      const periodSupplyRate = Number(growthLiquidityIndex) / Number(reserveLiquidityIndexBefore)
      const annualizedSupplyRate = annualizeSeconds > 0 ? periodSupplyRate * SECONDS_PER_YEAR / annualizeSeconds : periodSupplyRate
      if (annualizedSupplyRate > MAX_REASONABLE_SUPPLY_APR) continue

      const supplySideInterestAccrued = totalLiquidity * growthLiquidityIndex / reserveLiquidityIndexBefore
      const interestAccrued = Number(supplySideInterestAccrued) / Number(1 - reserveFactor)
      const revenueAccrued = interestAccrued - Number(supplySideInterestAccrued)

      // interest earned by Aave DAO suppliers of this reserve goes to the DAO, not to outside lenders
      const configuredDaoSupplier = pool.daoSupplierAssets?.[token]
      const daoSupplier = configuredDaoSupplier && options.fromTimestamp >= (configuredDaoSupplier.start ?? 0) ? configuredDaoSupplier : undefined
      const daoInterestAccrued = daoSupplier ? await getDaoSupplierInterest(options, daoSupplier.aToken, daoSupplier.suppliers, supplySideInterestAccrued, daoSupplier.wrapper) : 0n

      // interest earned by suppliers that another listing already books as its fees is not counted here
      const excludedSupplier = pool.excludedSupplierAssets?.[token]
      const excludedInterestAccrued = excludedSupplier && options.fromTimestamp >= (excludedSupplier.start ?? 0) ? await getDaoSupplierInterest(options, excludedSupplier.aToken, excludedSupplier.suppliers, supplySideInterestAccrued) : 0n

      balances.dailyFees.add(token, interestAccrued - Number(daoInterestAccrued) - Number(excludedInterestAccrued), METRIC.BORROW_INTEREST)
      balances.dailySupplySideRevenue.add(token, supplySideInterestAccrued - daoInterestAccrued - excludedInterestAccrued, METRIC.BORROW_INTEREST)
      balances.dailyProtocolRevenue.add(token, revenueAccrued, METRIC.BORROW_INTEREST)
      if (daoSupplier) {
        balances.dailyFees.add(token, daoInterestAccrued, `${METRIC.BORROW_INTEREST} ${daoSupplier.symbol}`)
        balances.dailySupplySideRevenue.add(token, 0, `${METRIC.BORROW_INTEREST} ${daoSupplier.symbol}`)
        balances.dailyProtocolRevenue.add(token, daoInterestAccrued, `${METRIC.BORROW_INTEREST} ${daoSupplier.symbol}`)
      }
    }
  }

  if (!pool.ignoreFlashloan) {
    // get flashloan fees. A pool that excludes transactions already split these logs above.
    const flashloanEvents = includedFlashloanEvents ?? await options.getLogs({
      target: pool.lendingPoolProxy,
      eventAbi: AaveAbis.FlashloanEvent,
    })
    if (flashloanEvents.length > 0) {
      // const FLASHLOAN_PREMIUM_TOTAL = await options.fromApi.call({
      //   target: pool.lendingPoolProxy,
      //   abi: AaveAbis.FLASHLOAN_PREMIUM_TOTAL,
      // })
      const FLASHLOAN_PREMIUM_TO_PROTOCOL = await options.fromApi.call({
        target: pool.lendingPoolProxy,
        abi: AaveAbis.FLASHLOAN_PREMIUM_TO_PROTOCOL,
      })
      // const flashloanFeeRate = Number(FLASHLOAN_PREMIUM_TOTAL) / 1e4
      const flashloanFeeProtocolRate = Number(FLASHLOAN_PREMIUM_TO_PROTOCOL) / 1e4
  
      for (const event of flashloanEvents) {
        const flashloanPremiumForProtocol = Number(event.premium) * flashloanFeeProtocolRate
  
        balances.dailyFees.add(event.asset, flashloanPremiumForProtocol, METRIC.FLASHLOAN_FEES)
        balances.dailyProtocolRevenue.add(event.asset, flashloanPremiumForProtocol, METRIC.FLASHLOAN_FEES)
        
        // we don't count flashloan premium for LP as fees
        // because they have already counted in liquidity index
        balances.dailySupplySideRevenue.add(event.asset, 0)
      }
    }
  }

  if (!pool.ignoreLiquidation) {
    // aave v3 has liquidation protocol fees which is a partition from liquidation bonus
    if (pool.version === 3) {
      const liquidationLogs: Array<any> = await options.getLogs({
        target: pool.lendingPoolProxy,
        eventAbi: AaveAbis.LiquidationEvent,
        // the transaction hash only comes with the raw log, every other pool just needs the args
        onlyArgs: !excludedTxHashes,
      })
      const liquidationEvents: Array<any> = !excludedTxHashes
        ? liquidationLogs
        : liquidationLogs.filter(log => !excludedTxHashes.has(String(log.transactionHash).toLowerCase())).map(log => log.args)
      if (liquidationEvents.length > 0) {
        const poolReserveConfigs = (await options.api.multiCall({
          abi: AaveAbis.getConfiguration,
          target: pool.lendingPoolProxy,
          calls: reservesList,
        })).map((config: any) => decodeReserveConfig(config.data))
    
        const reserveLiquidationConfigs: {[key: string]: {
          bonus: number;
          protocolFee: number;
        }} = {}
        const reserveEModeCategories: {[key: string]: number} = {}
        for (let i = 0; i < reservesList.length; i++) {
          const reserve = sdk.util.normalizeAddress(reservesList[i])
          reserveLiquidationConfigs[reserve] = {
            bonus: Number(reserveConfigs[i].liquidationBonus),
            protocolFee: Number(poolReserveConfigs[i].liquidationProtocolFee),
          }
          reserveEModeCategories[reserve] = Number(poolReserveConfigs[i].eModeCategory)
        }
        const eModeBonuses = await getEModeLiquidationBonuses(pool, options, liquidationEvents, reserveEModeCategories)
  
        for (const event of liquidationEvents) {
          /**
           * The math calculation for liquidation fees
           * 
           * where:
           * e - collateral amount emitted from the event (net of the protocol fee)
           * x - liquidation bonus rate
           * y - liquidation protocol fee rate
           * c - gross collateral seized from the borrower
           * b - liquidation bonus
           * b2 - liquidation bonus fees for protocol
           * 
           * 1. b = c - c / x
           * 
           * 2. b2 = yb
           * 
           * 3. e = c - b2
           * 
           * from 1, 2, 3:
           * c = e / (1 - y + y / x)
           * 
           */
    
          const e = Number(event.liquidatedCollateralAmount)
          const x = (eModeBonuses[`${sdk.util.normalizeAddress(event.user)}:${sdk.util.normalizeAddress(event.collateralAsset)}`] ?? reserveLiquidationConfigs[sdk.util.normalizeAddress(event.collateralAsset)].bonus) / PercentageMathDecimals
          const y = reserveLiquidationConfigs[sdk.util.normalizeAddress(event.collateralAsset)].protocolFee / PercentageMathDecimals

          // protocol fees from liquidation bonus, if no bonus (x = 0), expect b = b2
          const c = x > 0 ? e / (1 - y + y / x) : e
          const b = x > 0 ? (c - c / x) : 0
          const b2 = x > 0 ? b * y : b
          
          // count liquidation bonus as fees
          balances.dailyFees.add(event.collateralAsset, b, METRIC.LIQUIDATION_FEES)
  
          // count liquidation bonus for liquidator as supply side fees
          balances.dailySupplySideRevenue.add(event.collateralAsset, b - b2, METRIC.LIQUIDATION_FEES)
  
          // count liquidation bonus protocol fee as revenue
          balances.dailyProtocolRevenue.add(event.collateralAsset, b2, METRIC.LIQUIDATION_FEES)
        }
      }
    }
  }
}

export function aaveExport(exportConfig: {[key: string]: AaveAdapterExportConfig}) {
  const exportObject: BaseAdapter = {}
  Object.entries(exportConfig).map(([chain, config]) => {
    exportObject[chain] = {
      fetch: (async (options: FetchOptions) => {
        let dailyFees = options.createBalances()
        let dailyProtocolRevenue = options.createBalances()
        let dailySupplySideRevenue = options.createBalances()

        const aaveInsolventMarketsCacheKey = `tvl-adapter-cache/cache/insolvent-markets/aave.json`;
        const insolventMarketsDetails = await cache.readCache(aaveInsolventMarketsCacheKey, { readFromR2Cache: true });
        // Keyed by lowercased pool address, value is the cache's reason string.
        // The cache records when it first saw a pool in each list. Days before that keep their
        // fees, as helpers/curators does with the same field; with no date recorded the entry
        // applies to every day, as before.
        const appliesOnThisDay = (section: string, poolAddress: string) => {
          const firstSeen = insolventMarketsDetails.firstSeen?.[section]?.[options.chain] ?? {};
          const key = Object.keys(firstSeen).find(item => item.toLowerCase() === poolAddress.toLowerCase());
          const firstSeenTs = key === undefined ? undefined : firstSeen[key];
          return !firstSeenTs || options.dateString >= new Date(firstSeenTs * 1000).toISOString().split('T')[0];
        };
        const stuckReasons: Record<string, unknown> = {};
        for (const [poolAddress, reason] of Object.entries((insolventMarketsDetails.stuck ?? {})?.[options.chain] ?? {})) {
          if (appliesOnThisDay('stuck', poolAddress)) stuckReasons[poolAddress.toLowerCase()] = reason;
        }
        const insolventReasons: Record<string, unknown> = {};
        for (const [poolAddress, reason] of Object.entries((insolventMarketsDetails.insolvent ?? {})?.[options.chain] ?? {})) {
          if (appliesOnThisDay('insolvent', poolAddress)) insolventReasons[poolAddress.toLowerCase()] = reason;
        }

        for (const pool of config.pools) {
          const poolAddress = pool.lendingPoolProxy.toLowerCase();

          // Both lists name their offending reserves in the same "SYMBOL: reason" shape, so drop
          // those reserves and keep the rest of the pool. A reason we cannot read still drops the
          // whole pool, which is what both lists did before.
          const listed = poolAddress in insolventReasons || poolAddress in stuckReasons;
          const namedSymbols = collectNamedSymbols([insolventReasons[poolAddress], stuckReasons[poolAddress]]);
          if (listed && !namedSymbols?.length) continue;
          const skipReserveSymbols = namedSymbols?.length ? namedSymbols : undefined;

          await getPoolFees(pool, options, {
            dailyFees,
            dailySupplySideRevenue,
            dailyProtocolRevenue,
          }, skipReserveSymbols)
        }

        return {
          dailyFees,
          dailyRevenue: dailyProtocolRevenue,
          dailyProtocolRevenue,
          dailySupplySideRevenue,
        }
      }),
      start: config.start,
      ...(config.deadFrom ? { deadFrom: config.deadFrom } : {}),
    }
  })
  return exportObject
}

// --- Factory registry section ---

const aaveV1V2Methodology = {
  Fees: 'Include borrow interest, flashloan fee, liquidation fee and penalty paid by borrowers.',
  Revenue: 'Amount of fees go to Aave treasury.',
  SupplySideRevenue: 'Amount of fees distributed to suppliers.',
  ProtocolRevenue: 'Amount of fees go to Aave treasury.',
}

const aaveV1V2BreakdownMethodology = {
  Fees: {
    'Borrow Interest': 'All interest paid by borrowers from all markets (excluding GHO).',
    'Borrow Interest GHO': 'All interest paid by borrowers from GHO only.',
    'Liquidation Fees': 'Fees from liquidation penalty and bonuses.',
    'Flashloan Fees': 'Flashloan fees paid by flashloan borrowers and executors.',
  },
  Revenue: {
    'Borrow Interest': 'A portion of interest paid by borrowers from all markets (excluding GHO).',
    'Borrow Interest GHO': 'All 100% interest paid by GHO borrowers.',
    'Liquidation Fees': 'A portion of fees from liquidation penalty and bonuses.',
    'Flashloan Fees': 'A portion of fees paid by flashloan borrowers and executors.',
  },
  SupplySideRevenue: {
    'Borrow Interest': 'Amount of interest distributed to lenders from all markets (excluding GHO).',
    'Borrow Interest GHO': 'No supply side revenue for lenders on GHO market.',
    'Liquidation Fees': 'Fees from liquidation penalty and bonuses are distributed to lenders.',
    'Flashloan Fees': 'Flashloan fees paid by flashloan borrowers and executors are distributed to lenders.',
  },
  ProtocolRevenue: {
    'Borrow Interest': 'Amount of interest distributed to lenders from all markets (excluding GHO) are collected by Aave treasury.',
    'Borrow Interest GHO': 'All interest paid on GHO market are collected by Aave treasury.',
    'Liquidation Fees': 'A portion of fees from liquidation penalty and bonuses are colected by Aave treasury.',
    'Flashloan Fees': 'A portion of fees paid by flashloan borrowers and executors are collected by Aave treasury.',
  },
}

function aaveAdapter(config: {[key: string]: AaveAdapterExportConfig}, global?: Partial<SimpleAdapter>): SimpleAdapter {
  return { version: 2, pullHourly: true, adapter: aaveExport(config), ...global };
}

export const aaveProtocolConfigs: Record<string, { config: {[key: string]: AaveAdapterExportConfig}, global?: Partial<SimpleAdapter> }> = {
  // Aave V3 pool and data provider: https://kittypunch.gitbook.io/kittypunch-docs/protocols-and-products-abstract/kona-lend
  // Pool creation: https://abscan.org/tx/0x0b4de9b171e88900a701de525520bf4fb1ed120417c5d3441cd104ee3a6aeed7
  'kittypunch-kona-lend': {
    config: {
      [CHAIN.ABSTRACT]: {
        start: '2025-12-10',
        pools: [{
          version: 3,
          lendingPoolProxy: '0x8f16B5713F412C5dE4951Aaf678Eb8409101f819',
          dataProvider: '0xDfc422c8793864ecD12Bc59F2024614034BcB078',
        }],
      },
    },
  },
  // Data providers from the dtrinity-dlend TVL adapter (DefiLlama-Adapters registries/aave.js);
  // pools read from each data provider's ADDRESSES_PROVIDER().getPool(); start = pool creation date
  'dtrinity-dlend': {
    config: {
      [CHAIN.FRAXTAL]: {
        start: '2024-11-25',
        pools: [{
          version: 3,
          lendingPoolProxy: '0xd76c827ee2ce1e37c37fc2ce91376812d3c9bce2',
          dataProvider: '0xFB3adf4c845fD6352D24F3F0981eb7954401829c',
        }],
      },
      [CHAIN.SONIC]: {
        start: '2025-04-17',
        pools: [{
          version: 3,
          lendingPoolProxy: '0xedc3cfb1aa36c570cc1d374876268bdda2d460cc',
          dataProvider: '0xB245F8321E7A4938DEf8bDb2D5E2E16481268c42',
        }],
      },
      [CHAIN.ETHEREUM]: {
        start: '2025-12-10',
        pools: [{
          version: 3,
          lendingPoolProxy: '0x6598dad18bda89a0e58a1f427c8cebc0de90f153',
          dataProvider: '0x7BC6d94344392ac7898Ce197Ae382e21c71347f2',
        }],
      },
    },
  },
  'fathom-lending': {
    config: {
      [CHAIN.XDC]: {
        start: "2024-04-03",
        pools: [{
          version: 3,
          lendingPoolProxy: '0x70d8005e3c8c7e383fe35fa40156042f3393449f',
          dataProvider: '0x7fa488a5C88E9E35B0B86127Ec76B0c1F0933191',
        }],
      },
    },
  },
  'aave-v1': {
    config: {
      [CHAIN.ETHEREUM]: {
        start: '2020-01-09',
        pools: [
          {
            version: 1,
            lendingPoolProxy: '0x398eC7346DcD622eDc5ae82352F02bE94C62d119',
            dataProvider: '0x082B0cA59f2122c94E5F57Db0085907fa9584BA6',
          },
        ],
      },
    },
    global: { methodology: aaveV1V2Methodology, breakdownMethodology: aaveV1V2BreakdownMethodology },
  },
  'aave-v2': {
    config: {
      [CHAIN.ETHEREUM]: {
        start: '2020-12-01',
        pools: [
          {
            version: 2,
            lendingPoolProxy: '0x7d2768de32b0b80b7a3454c06bdac94a69ddc7a9',
            dataProvider: '0x057835ad21a177dbdd3090bb1cae03eacf78fc6d',
          },
        ],
      },
      [CHAIN.POLYGON]: {
        start: '2021-04-01',
        pools: [
          {
            version: 2,
            lendingPoolProxy: '0x8dff5e27ea6b7ac08ebfdf9eb090f32ee9a30fcf',
            dataProvider: '0x7551b5d2763519d4e37e8b81929d336de671d46d',
          },
        ],
      },
      [CHAIN.AVAX]: {
        start: '2021-09-21',
        pools: [
          {
            version: 2,
            lendingPoolProxy: '0x4f01aed16d97e3ab5ab2b501154dc9bb0f1a5a2c',
            dataProvider: '0x65285e9dfab318f57051ab2b139cccf232945451',
          },
        ],
      },
    },
    global: { methodology: aaveV1V2Methodology, breakdownMethodology: aaveV1V2BreakdownMethodology },
  },
  'yei-finance': {
    config: {
      [CHAIN.SEI]: {
        start: '2024-06-03',
        pools: [
          {
            version: 3,
            ignoreFlashloan: true,
            ignoreLiquidation: true,
            lendingPoolProxy: '0x4a4d9abd36f923cba0af62a39c01dec2944fb638',
            dataProvider: '0x60c82a40c57736a9c692c42e87a8849fb407f0d6',
          },
        ],
      },
    },
  },
  'zerolend': {
    config: {
      [CHAIN.ETHEREUM]: {
        start: '2024-03-04',
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0x3bc3d34c32cc98bf098d832364df8a222bbab4c0',
            dataProvider: '0x47223d4ea966a93b2cc96ffb4d42c22651fadfcf',
          },
          {
            version: 3,
            lendingPoolProxy: '0xCD2b31071119D7eA449a9D211AC8eBF7Ee97F987',
            dataProvider: '0x31063F7CA8ef4089Db0dEdf8D6e35690B468A611',
          },
          {
            version: 3,
            lendingPoolProxy: '0xD3a4DA66EC15a001466F324FA08037f3272BDbE8',
            dataProvider: '0x298ECDcb0369Aef75cBbdA3e46a224Cfe622E287',
          },
        ],
      },
      [CHAIN.BLAST]: {
        start: '2024-03-01',
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0xa70b0f3c2470abbe104bdb3f3aaa9c7c54bea7a8',
            dataProvider: '0xc6df4dddbfacb866e78dcc01b813a41c15a08c10',
          },
        ],
      },
      [CHAIN.LINEA]: {
        start: '2024-03-10',
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0x2f9bb73a8e98793e26cb2f6c4ad037bdf1c6b269',
            dataProvider: '0x67f93d36792c49a4493652b91ad4bd59f428ad15',
          },
          {
            version: 3,
            lendingPoolProxy: '0xc6ff96AefD1cC757d56e1E8Dcc4633dD7AA5222D',
            dataProvider: '0x9aFB91a3cfB9aBc8Cbc8429aB57b6593FE36E173',
          },
        ],
      },
      [CHAIN.ERA]: {
        start: '2023-07-17',
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0x4d9429246ea989c9cee203b43f6d1c7d83e3b8f8',
            dataProvider: '0xb73550bc1393207960a385fc8b34790e5133175e',
          },
        ],
      },
      [CHAIN.MANTA]: {
        start: '2024-01-01',
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0x2f9bb73a8e98793e26cb2f6c4ad037bdf1c6b269',
            dataProvider: '0x67f93d36792c49a4493652b91ad4bd59f428ad15',
            stuckReserves: [
              {
                reserve: "0xEc901DA9c68E90798BbBb74c11406A32A70652C3", // StakeStone Ether (STONE)
                from: "2024-08-10",
                reason:
                  "STONE borrowed against wstETH mispriced by the oracle ($4,713 vs ~$2,900). Borrowers fully liquidated on 2024-08-09.",
              },
              {
                reserve: ADDRESSES.manta.WETH,
                from: "2024-10-21",
                reason:
                  "WETH borrowed against wstETH mispriced by the oracle ($4,713 vs ~$2,900). Bad debt grew to over 50% of outstanding debt by 2024-10-20.",
              },
            ],
          },
        ],
      },
      [CHAIN.BASE]: {
        start: '2024-09-24',
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0x766f21277087E18967c1b10bF602d8Fe56d0c671',
            dataProvider: '0xA754b2f1535287957933db6e2AEE2b2FE6f38588',
          },
        ],
      },
      [CHAIN.ZIRCUIT]: {
        start: '2024-09-05',
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0x2774C8B95CaB474D0d21943d83b9322Fb1cE9cF5',
            dataProvider: '0xA754b2f1535287957933db6e2AEE2b2FE6f38588',
          },
        ],
      },
      [CHAIN.CORN]: {
        start: '2024-12-11',
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0x927b3A8e5068840C9758b0b88207b28aeeb7a3fd',
            dataProvider: '0x2f7e54ff5d45f77bFfa11f2aee67bD7621Eb8a93',
          },
        ],
      },
      [CHAIN.BERACHAIN]: {
        start: '2025-02-11',
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0xE96Feed449e1E5442937812f97dB63874Cd7aB84',
            dataProvider: '0x26416E170aDb35B0d23800602cf98853dBDeB74F',
          },
        ],
      },
      [CHAIN.ABSTRACT]: {
        start: '2025-05-14',
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0x7C4baE19949D77B7259Dc4A898e64DC5c2d10b02',
            dataProvider: '0x8EEAE4dD40EBee7Bb6471c47d4d867539CF53ccF',
          },
        ],
      },
      [CHAIN.HEMI]: {
        start: '2025-03-12',
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0xdB7e029394a7cdbE27aBdAAf4D15e78baC34d6E8',
            dataProvider: '0x9698FdF843cbe4531610aC231B0047d9FFc13bC6',
          },
        ],
      },
    },
  },
  'tokos-fi': {
    config: {
      [CHAIN.SOMNIA]: {
        start: '2025-09-11',
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0xEC6758e6324c167DB39B6908036240460a2b0168',
            dataProvider: '0x6A8c1d9ff923B75D662Ee839E4AD8949279bAF10',
          },
        ],
      },
    },
  },
  'tydro': {
    config: {
      [CHAIN.INK]: {
        start: '2025-10-13',
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0x2816cf15F6d2A220E789aA011D5EE4eB6c47FEbA',
            dataProvider: '0x96086C25d13943C80Ff9a19791a40Df6aFC08328',
            useNormalizedIncome: true,
          },
        ],
      },
    },
  },
  'hypurrfi': {
    config: {
      [CHAIN.HYPERLIQUID]: {
        start: '2025-02-20',
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0xcecce0eb9dd2ef7996e01e25dd70e461f918a14b',
            dataProvider: '0x895c799a5bbdcb63b80bee5bd94e7b9138d977d6',
            selfLoanAssets: {
              '0xca79db4b49f608ef54a5cb813fbed3a6387bc645': 'USDXL',
            },
          },
        ],
      },
    },
    global: {
      methodology: {
        Fees: 'Include borrow interest, flashloan fee, liquidation fee and penalty paid by borrowers.',
        Revenue: 'Amount of fees go to HypurrFi treasury.',
        SupplySideRevenue: 'Amount of fees distributed to suppliers.',
        ProtocolRevenue: 'Amount of fees go to HypurrFi treasury.',
      },
      breakdownMethodology: {
        Fees: {
          [METRIC.BORROW_INTEREST]: 'All interest paid by borrowers from all markets (excluding USDXL).',
          'Borrow Interest USDXL': 'All interest paid by borrowers from USDXL only.',
          [METRIC.LIQUIDATION_FEES]: 'Fees from liquidation penalty and bonuses.',
          [METRIC.FLASHLOAN_FEES]: 'Flashloan fees paid by flashloan borrowers and executors.',
        },
        Revenue: {
          [METRIC.BORROW_INTEREST]: 'A portion of interest paid by borrowers from all markets (excluding USDXL).',
          'Borrow Interest USDXL': 'All 100% interest paid by USDXL borrowers.',
          [METRIC.LIQUIDATION_FEES]: 'A portion of fees from liquidation penalty and bonuses.',
          [METRIC.FLASHLOAN_FEES]: 'A portion of fees paid by flashloan borrowers and executors.',
        },
        SupplySideRevenue: {
          [METRIC.BORROW_INTEREST]: 'Amount of interest distributed to lenders from all markets (excluding USDXL).',
          'Borrow Interest USDXL': 'No supply side revenue for lenders on USDXL market.',
          [METRIC.LIQUIDATION_FEES]: 'Fees from liquidation penalty and bonuses are distributed to lenders.',
          [METRIC.FLASHLOAN_FEES]: 'Flashloan fees paid by flashloan borrowers and executors are distributed to lenders.',
        },
        ProtocolRevenue: {
          [METRIC.BORROW_INTEREST]: 'Amount of interest distributed to lenders from all markets (excluding USDXL) are collected by HypurrFi treasury.',
          'Borrow Interest USDXL': 'All interest paid on USDXL market are collected by HypurrFi treasury.',
          [METRIC.LIQUIDATION_FEES]: 'A portion of fees from liquidation penalty and bonuses are colected by HypurrFi treasury.',
          [METRIC.FLASHLOAN_FEES]: 'A portion of fees paid by flashloan borrowers and executors are collected by HypurrFi treasury.',
        },
      },
    },
  },
  'avalon': {
    config: {
      [CHAIN.MERLIN]: {
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0xea5c99a3cca5f95ef6870a1b989755f67b6b1939',
            dataProvider: '0x5f314b36412765f3e1016632fd1ad528929536ca',
            stuckReserves: [
              { reserve: ADDRESSES.merlin.WBTC, from: '2026-06-05', reason: 'WBTC borrowed against M-USDT priced at $1 by the oracle; borrowers underwater, no repayments' },
              { reserve: ADDRESSES.merlin.WBTC_1, from: '2026-07-28', reason: 'M-BTC borrowed against M-USDT priced at $1 by the oracle; borrowers underwater, no repayments' },
              { reserve: '0x41D9036454BE47d3745A823C4aaCD0e29cFB0f71', from: '2026-09-22', reason: 'SolvBTC.MERL borrowed against M-USDT priced at $1 by the oracle; borrowers underwater, no repayments' },
            ],
          },
          {
            version: 3,
            lendingPoolProxy: '0x155d50D9c1D589631eA4E2eaD744CE82622AD9D3',
            dataProvider: '0x623700Fee1dF64088f258e2c4DAB4D6aEac4dDA6',
          },
          {
            version: 3,
            lendingPoolProxy: '0xdCB0FAA822B99B87E630BF47399C5a0bF3C642cf',
            dataProvider: '0x883cb2E2d9c5D4D9aF5b0d37fc39Fa2284405682',
          },
        ],
      },
      [CHAIN.BITLAYER]: {
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0xEA5c99A3cca5f95Ef6870A1B989755f67B6B1939',
            dataProvider: '0x5F314b36412765f3E1016632fD1Ad528929536CA',
          },
          {
            version: 3,
            lendingPoolProxy: '0xeD6d6d18F20f8b419B5442C43D3e48EE568dEc14',
            dataProvider: '0x4c25c261Fe47bC216113D140BaF72B05E151bcE4',
          },
          {
            version: 3,
            lendingPoolProxy: '0xC486115C7db399F0e080A3713BF01B65CC8A5b64',
            dataProvider: '0x898D0EF6E20B7597728AEB41169c22608Fe4b234',
          },
        ],
      },
      [CHAIN.CORE]: {
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0x67197de79b2a8fc301bab591c78ae5430b9704fd',
            dataProvider: '0x802cb61844325dc9a161bc3a498e3be1b7b6fe00',
          },
          {
            version: 3,
            lendingPoolProxy: '0x2f3552CE2F071B642Deeae5c84eD2EEe3Ed08D43',
            dataProvider: '0x5c78EbB34cC5b52146D107365A66E37a677Fcf50',
          },
          {
            version: 3,
            lendingPoolProxy: '0x7f6f0e50dB09C49027314103aa5a8F6Db862dBd0',
            dataProvider: '0x2752237ccC6aB5e4B9e9BFca57D7a6956aF4FE3d',
          },
        ],
      },
      [CHAIN.BSC]: {
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0xf9278c7c4aefac4ddfd0d496f7a1c39ca6bca6d4',
            dataProvider: '0x672b19dda450120c505214d149ee7f7b6ded8c39',
          },
          {
            version: 3,
            lendingPoolProxy: '0x77fF9B0cdbb6039b9D42d92d7289110E6CCD3890',
            dataProvider: '0x9515dC23bBE46f9C9885D24Fa276745A11b7f9D8',
          },
          {
            version: 3,
            lendingPoolProxy: '0xeCaC6332e2De19e8c8e6Cd905cb134E980F18cC4',
            dataProvider: '0x58c937fa2D147117dB43d187f9411151edfFf03c',
          },
          {
            version: 3,
            lendingPoolProxy: '0x795Ae4Bd3B63aA8657a7CC2b3e45Fb0F7c9ED9Cc',
            dataProvider: '0xF828A73cB00072843241C6294ed778F26854fe5C',
          },
          {
            version: 3,
            lendingPoolProxy: '0x05C194eE95370ED803B1526f26EFd98C79078ab5',
            dataProvider: '0x56F817eF5D1945E0772496020ff0F72c3984B351',
          },
          {
            version: 3,
            lendingPoolProxy: '0x6935B1196426586b527c8D13Ce42ff12eEc2A5fC',
            dataProvider: '0xA34F1a928024E3609C8968fEA90C747e8D1fA20f',
          },
          {
            version: 3,
            lendingPoolProxy: '0x4B801fb6f0830D070f40aff9ADFC8f6939Cc1F8D',
            dataProvider: '0x2c4aEB7C9f0D196a51136B3c7bec49cB2DBD1966',
          },
          {
            version: 3,
            lendingPoolProxy: '0x390166389f5D30281B9bDE086805eb3c9A10F46F',
            dataProvider: '0x5b9b3C211B81627Cc6b46824CB26829F31A587dc',
          },
          {
            version: 3,
            lendingPoolProxy: '0x54925C6dDeB73A962B3C3A21B10732eD5548e43a',
            dataProvider: '0x5157f63bE7808DEB090Eee7762e917745896A09E',
          },
        ],
      },
      [CHAIN.TAIKO]: {
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0xA7f1c55530B1651665C15d8104663B3f03E3386f',
            dataProvider: '0x43248dF19B9B55f7b488CF68A1224308Af2D81eC',
          },
          {
            version: 3,
            lendingPoolProxy: '0x9dd29AA2BD662E6b569524ba00C55be39e7B00fB',
            dataProvider: '0xF6Aa54a5b60c324602C9359E8221423793e5205d',
          },
        ],
      },
      [CHAIN.SONIC]: {
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0x6CCE1BC3fe54C9B1915e5f01ee076E4c4C3Cdd19',
            dataProvider: '0x28350E38f241d7F24106CE5eaB1684D6ebEB4700',
          },
          {
            version: 3,
            lendingPoolProxy: '0x974E2B16ddbF0ae6F78b4534353c2871213f2Dc9',
            dataProvider: '0x23f02C2eeFe2010298Ab74059393326d3df59a02',
          },
        ],
      },
      [CHAIN.BOB]: {
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0x35B3F1BFe7cbE1e95A3DC2Ad054eB6f0D4c879b6',
            dataProvider: '0xfabb0fDca4348d5A40EB1BB74AEa86A1C4eAd7E2',
          },
          {
            version: 3,
            lendingPoolProxy: '0x6d8fE6EAa893860aA1B877A8cA4f0A6cbd4249f7',
            dataProvider: '0x100AC26ad2c253B18375f1dC4BC0EeeB66DEBc88',
          },
          {
            version: 3,
            lendingPoolProxy: '0x99a05a9210B2861ccED5db7696eED3f4D73EB70c',
            dataProvider: '0x28292e1ca36e400FB7d0B66AaA99EB808E3Cb8cB',
          },
        ],
      },
      [CHAIN.ARBITRUM]: {
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0xe1ee45db12ac98d16f1342a03c93673d74527b55',
            dataProvider: '0xec579d2ce07401258710199ff12a5bb56e086a6f',
          },
          {
            version: 3,
            lendingPoolProxy: '0x4B801fb6f0830D070f40aff9ADFC8f6939Cc1F8D',
            dataProvider: '0x2c4aEB7C9f0D196a51136B3c7bec49cB2DBD1966',
          },
        ],
      },
      [CHAIN.ETHEREUM]: {
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0x35B3F1BFe7cbE1e95A3DC2Ad054eB6f0D4c879b6',
            dataProvider: '0xfabb0fDca4348d5A40EB1BB74AEa86A1C4eAd7E2',
          },
          {
            version: 3,
            lendingPoolProxy: '0x1c8091b280650aFc454939450699ECAA67C902d9',
            dataProvider: '0x2eE0438BCC1876cEA2c6fc43dD21417cF3D1c2eF',
          },
          {
            version: 3,
            lendingPoolProxy: '0xE0E468687703dD02BEFfB0BE13cFB109529F38e0',
            dataProvider: '0x87Ed94868f6fbaA834Db81a1C5854c445caCaB67',
          },
        ],
      },
      [CHAIN.MODE]: {
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0x7454E4ACC4B7294F740e33B81224f50C28C29301',
            dataProvider: '0xC5b05b7092257Ee3eEAf013198d30F1E8179B6C9',
          },
          {
            version: 3,
            lendingPoolProxy: '0x2c373aAB54b547Be9b182e795bed34cF9955dc34',
            dataProvider: '0x8F016F5dac399F20B34E35CBaF1dFf12eeE2dE74',
          },
        ],
      },
      [CHAIN.BSQUARED]: {
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0xC0843a5A8527FD7221256893D4a4305145937E8c',
            dataProvider: '0x4Ea93E846b8C6E7b3D5a5BEDF4fe6B8AED58FCEe',
          },
        ],
      },
      [CHAIN.BASE]: {
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0x6374a1F384737bcCCcD8fAE13064C18F7C8392e5',
            dataProvider: '0xA9D15C669940a757Ab76C6604f2f8f1e198f7D50',
          },
        ],
      },
      [CHAIN.SCROLL]: {
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0xA90FB5234A659b7e5738775F8B48f8f833b3451C',
            dataProvider: '0x18cbe70602Ee17f79D56971F685E9EaF49DA53F2',
          },
        ],
      },
      [CHAIN.IOTEX]: {
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0x29ee512b76f58ff4d281c49c7d1b6b248c79f009',
            dataProvider: '0xBa77520d38953BF6a8395D118CfF714Ed672533f',
          },
          {
            version: 3,
            lendingPoolProxy: '0x99a05a9210B2861ccED5db7696eED3f4D73EB70c',
            dataProvider: '0x28292e1ca36e400FB7d0B66AaA99EB808E3Cb8cB',
          },
          {
            version: 3,
            lendingPoolProxy: '0x4B801fb6f0830D070f40aff9ADFC8f6939Cc1F8D',
            dataProvider: '0x2c4aEB7C9f0D196a51136B3c7bec49cB2DBD1966',
          },
        ],
      },
      [CHAIN.KLAYTN]: {
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0xCf1af042f2A071DF60a64ed4BdC9c7deE40780Be',
            dataProvider: '0xddD3D480521bc027596e078BCd1b838d50Daa076',
            stuckReserves: [
              { reserve: ADDRESSES.klaytn.WKLAY_1, from: '2025-06-20', reason: '99% owed by 0x5577e8b9, left with no collateral after the 2025-06-12 liquidations' },
            ],
          },
          {
            version: 3,
            lendingPoolProxy: '0x4659F938458afB37F3340270FC9CdFe665809c1b',
            dataProvider: '0x276c5119f63119921667842dA3B71EE10Ac486eA',
          },
        ],
      },
      [CHAIN.ZETA]: {
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0x6935B1196426586b527c8D13Ce42ff12eEc2A5fC',
            dataProvider: '0xA34F1a928024E3609C8968fEA90C747e8D1fA20f',
          },
          {
            version: 3,
            lendingPoolProxy: '0x7454E4ACC4B7294F740e33B81224f50C28C29301',
            dataProvider: '0xC5b05b7092257Ee3eEAf013198d30F1E8179B6C9',
          },
        ],
      },
      [CHAIN.CORN]: {
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0xd412D77A4920317ffb3F5deBAD29B1662FBA53DF',
            dataProvider: '0x56552f4407113894Bfce34b5b88C57b941AFc519',
          },
          {
            version: 3,
            lendingPoolProxy: '0xd63C731c8fBC672B69257f70C47BD8e82C9efBb8',
            dataProvider: '0xf0d077728D424Ee6C6Eba82d23ce56C2e91E57Ea',
          },
          {
            version: 3,
            lendingPoolProxy: '0xdef0EB584700Fc81C73ACcd555cB6cea5FB85C3e',
            dataProvider: '0x867885c1dB3020E25A86Db7e20E35dC7b81d76A2',
          },
          {
            version: 3,
            lendingPoolProxy: '0xC1bFbF4E0AdCA79790bfa0A557E4080F05e2B438',
            dataProvider: '0x5EcDC2432ED77cD8E2cE6183712c5cc712c40ec0',
          },
        ],
      },
      [CHAIN.DUCKCHAIN]: {
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0x6d8fE6EAa893860aA1B877A8cA4f0A6cbd4249f7',
            dataProvider: '0x100AC26ad2c253B18375f1dC4BC0EeeB66DEBc88',
          },
          {
            version: 3,
            lendingPoolProxy: '0xbA41c92B8FE13f806974cd9fd3F285B0b8b44495',
            dataProvider: '0x912b425D867a09608A884C83b3D5075E9037Aa6a',
          },
        ],
      },
      // [CHAIN.SEI]: {
      //   pools: [
      //     {
      //       version: 3,
      //       lendingPoolProxy: '0xE5eB6aBbA365A49C8624532acaed54A47cc36D3C',
      //       dataProvider: '0x16b9b88B773C1a1aBA6D305e0560171405d45121',
      //     },
      //   ],
      // },
    },
  },
  'colend-protocol': {
    config: {
      [CHAIN.CORE]: {
        start: '2024-04-16',
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0x0cea9f0f49f30d376390e480ba32f903b43b19c5',
            dataProvider: '0x567af83d912c85c7a66d093e41d92676fa9076e3',
          },
        ],
      },
    },
  },
  'extra-finance-xlend': {
    config: {
      [CHAIN.OPTIMISM]: {
        start: '2024-11-07',
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0x345D2827f36621b02B783f7D5004B4a2fec00186',
            dataProvider: '0xCC61E9470B5f0CE21a3F6255c73032B47AaeA9C0',
          },
        ],
      },
      [CHAIN.BASE]: {
        start: '2024-03-01',
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0x09b11746DFD1b5a8325e30943F8B3D5000922E03',
            dataProvider: '0x1566DA4640b6a0b32fF309b07b8df6Ade40fd98D',
          },
        ],
      },
    },
  },
  'hyperlend': {
    config: {
      [CHAIN.HYPERLIQUID]: {
        start: '2025-03-22',
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0x00A89d7a5A02160f20150EbEA7a2b5E4879A1A8b',
            dataProvider: '0x5481bf8d3946E6A3168640c1D7523eB59F055a29',
          },
        ],
      },
    },
  },
  'hyperyield': {
    config: {
      [CHAIN.HYPERLIQUID]: {
        start: '2025-03-04',
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0x8Cc02b048deA40d8D0D13eac9866F5bb42D3F4E9',
            dataProvider: '0xf8b130AaF759C24d91BeC7Dd64e4A82D2CF51194',
          },
          {
            version: 3,
            lendingPoolProxy: '0xC0Fd3F8e8b0334077c9f342671be6f1a53001F12',
            dataProvider: '0x022f164ddba35a994ad0f001705e9c187156e244',
          },
        ],
      },
    },
  },
  'kinza-finance': {
    config: {
      [CHAIN.BSC]: {
        start: '2023-09-01',
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0xcb0620b181140e57d1c0d8b724cde623ca963c8c',
            dataProvider: '0x09ddc4ae826601b0f9671b9edffdf75e7e6f5d61',
          },
        ],
      },
      [CHAIN.OP_BNB]: {
        start: '2023-10-12',
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0x3Aadc38eBAbD6919Fbd00C118Ae6808CBfE441CB',
            dataProvider: '0xBb5f2d30c0fC9B0f71f7B19DaF19e7Cf3D23eb5E',
          },
        ],
      },
      [CHAIN.ETHEREUM]: {
        start: '2024-03-26',
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0xeA14474946C59Dee1F103aD517132B3F19Cef1bE',
            dataProvider: '0xE44990a8a732605Eddc0870597d2Cf4A2637F038',
          },
        ],
      },
      [CHAIN.MANTLE]: {
        start: '2024-05-17',
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0x5757b15f60331eF3eDb11b16ab0ae72aE678Ed51',
            dataProvider: '0x18cc2c55b429EE08748951bBD33FF2e68c95ec38',
          },
        ],
      },
    },
  },
  'lava': {
    config: {
      [CHAIN.ARBITRUM]: {
        start: '2024-04-02',
        // drained on 2024-10-02 by a single 6.63M USDC borrow that was never repaid; later index growth is unpaid bad debt
        deadFrom: '2024-10-02',
        pools: [
          {
            version: 2,
            lendingPoolProxy: '0x3Ff516B89ea72585af520B64285ECa5E4a0A8986',
            dataProvider: '0x8Cb093763cD2EB1e418eaEFfFC4f20c1665304a2',
          },
        ],
      },
    },
  },
  'lendle': {
    config: {
      [CHAIN.MANTLE]: {
        start: '2022-03-20',
        pools: [
          {
            version: 2,
            lendingPoolProxy: '0xCFa5aE7c2CE8Fadc6426C1ff872cA45378Fb7cF3',
            dataProvider: '0x552b9e4bae485C4B7F540777d7D25614CdB84773',
          },
        ],
      },
    },
  },
  // "more-markets": moved to fees/more-markets.ts: it excludes the 2026-11-16 exploit
  'pac-finance': {
    config: {
      [CHAIN.BLAST]: {
        start: '2024-03-01',
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0xd2499b3c8611E36ca89A70Fda2A72C49eE19eAa8',
            dataProvider: '0x742316f430002D067dC273469236D0F3670bE446',
          },
        ],
      },
    },
  },
  'realt-rmm-marketplace-v2': {
    config: {
      [CHAIN.XDAI]: {
        start: '2024-01-23',
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0xFb9b496519fCa8473fba1af0850B6B8F476BFdB3',
            dataProvider: '0x11B45acC19656c6C52f93d8034912083AC7Dd756',
          },
        ],
      },
    },
  },
  'realt-rmm-marketplace': {
    config: {
      [CHAIN.XDAI]: {
        start: '2022-01-22',
        pools: [
          {
            version: 2,
            lendingPoolProxy: '0x5B8D36De471880Ee21936f328AAB2383a280CB2A',
            dataProvider: '0x8956488Dc17ceA7cBEC19388aEbDB37273F523BE',
          },
        ],
      },
    },
  },
  'sakefinance': {
    config: {
      [CHAIN.SONEIUM]: {
        start: '2025-01-09',
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0x3C3987A310ee13F7B8cBBe21D97D4436ba5E4B5f',
            dataProvider: '0x2BECa16DAa6Decf9C6F85eBA8F0B35696A3200b3',
          },
          {
            version: 3,
            lendingPoolProxy: '0x0Bd12d3C4E794cf9919618E2bC71Bdd0C4FF1cF6',
            dataProvider: '0x3b5FDb25672A0ea560E66905B97d0c818a00f5eb',
          },
        ],
      },
    },
  },
  'seamless-v1': {
    config: {
      [CHAIN.BASE]: {
        start: '2023-09-01',
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0x8F44Fd754285aa6A2b8B9B97739B79746e0475a7',
            dataProvider: '0x2A0979257105834789bC6b9E1B00446DFbA8dFBa',
          },
        ],
      },
    },
  },
  'superlend': {
    config: {
      [CHAIN.ETHERLINK]: {
        start: '2024-10-04',
        deadFrom: '2026-08-27',
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0x3bD16D195786fb2F509f2E2D7F69920262EF114D',
            dataProvider: '0x99e8269dDD5c7Af0F1B3973A591b47E8E001BCac',
          },
        ],
      },
    },
  },
  'unleash-protocol': {
    config: {
      [CHAIN.STORY]: {
        start: '2025-02-13',
        // drained on 2025-12-30 through an unauthorized contract upgrade, operations suspended; last pool event 2025-12-29
        deadFrom: '2025-12-30',
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0xC62Af8aa9E2358884B6e522900F91d3c924e1b38',
            dataProvider: '0x970C24ABaEA0dddf1b1C328237001c74Bb96c9e4',
          },
        ],
      },
    },
  },
  'vicuna-lending': {
    config: {
      [CHAIN.SONIC]: {
        start: '2025-02-07',
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0xaa1C02a83362BcE106dFf6eB65282fE8B97A1665',
            dataProvider: '0xc67850eCd0EC9dB4c0fD65C1Ad43a53025e6d54D',
          },
          {
            version: 3,
            lendingPoolProxy: '0x220fc1bEcC9bbE1a9dD81795F0505cC36E1B2563',
            dataProvider: '0xe78536507675de30D375C6d2B5dA1a99819Ea9fa',
          },
          {
            version: 3,
            lendingPoolProxy: '0x3C7FEA4d4c3EbBf19E73b6C99CE4B8884B87Bfa6',
            dataProvider: '0x94e8122dF227B34998Ba7523ad88c943191cF4F1',
          },
        ],
      },
    },
  },
  'primefi-xyz': {
    config: {
      [CHAIN.BASE]: {
        start: '2025-09-25',
        pools: [
          {
            version: 2,
            lendingPoolProxy: '0x8a619D8E3BfAb54F7C30Ef39Ce16c53429c739C3',
            dataProvider: '0x7b7Cd09465ff2cab67360D5CD24A3Cc3ad0C856a',
            stuckReserves: [
              { reserve: ADDRESSES.base.USDC, from: '2026-06-15', reason: 'borrowed by psXDC-collateral wallets linked to the liquidation fee receiver 0xF2e2A496, never repaid' },
              { reserve: ADDRESSES.base.WETH, from: '2026-07-13', reason: '100% utilized at the max rate since 07-08, $24 repaid since' },
            ],
          },
        ],
      },
      [CHAIN.HYPERLIQUID]: {
        start: '2025-09-25',
        pools: [
          {
            version: 2,
            lendingPoolProxy: '0xb339448E13E273f6F46e3390e0932Ab7fF9F113F',
            dataProvider: '0x3Bc108Ca0202739FC65bf453A255E5c49Ba6544a',
            stuckReserves: [
              { reserve: ADDRESSES.hyperliquid.USDC, from: '2026-09-04', reason: 'borrowed by psXDC-collateral wallets linked to the liquidation fee receiver 0xF2e2A496, never repaid' },
              { reserve: ADDRESSES.hyperliquid.USDT0, from: '2026-09-04', reason: '92% owed by the liquidation fee receiver 0xF2e2A496, never repaid' },
              { reserve: ADDRESSES.hyperliquid.WHYPE, from: '2026-09-27', reason: 'borrowers below HF 1 and not liquidated since 09-26' },
            ],
          },
        ],
      },
      [CHAIN.XDC]: {
        start: '2025-10-13',
        pools: [
          {
            version: 2,
            lendingPoolProxy: '0x8a619D8E3BfAb54F7C30Ef39Ce16c53429c739C3',
            dataProvider: '0x2E6bA568aaebadb4db3E018313ee34baD0328988',
            stuckReserves: [
              { reserve: '0xfA2958CB79b0491CC627c1557F441eF849Ca8eb1', from: '2026-04-22', reason: 'USDC 97% borrowed by psXDC-collateral wallets linked to the liquidation fee receiver 0xF2e2A496, never repaid' },
              { reserve: ADDRESSES.xdc.WXDC, from: '2026-06-30', reason: '69% of the debt never repaid' },
              { reserve: '0xcdA5b77E2E2268D9E09c874c1b9A4c3F07b37555', from: '2026-03-18', reason: 'USDT 67% borrowed by wallet 0x24bD, $41 repaid since' },
            ],
          },
        ],
      },
    },
  },
  'zentra': {
    config: {
      [CHAIN.CITREA]: {
        start: '2026-01-28',
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0xfb7908150b738e7dB9862007c66C9eb7850706F5',
            dataProvider: '0x0FC811fE6bD0Be53717f9ca722E30a7bc4B90C31',
            useNormalizedIncome: true,
          },
        ],
      },
    },
  },
  'vena-finance': {
    config: {
      [CHAIN.FLUENT]: {
        start: '2026-04-03',
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0xD6E69976C8Aea2A4075Bc637fE8881672FF14013',
            dataProvider: '0xb6eEF266933382661827E36fE3f936396e80166E',
          },
        ],
      },
    },
  },
  'purrlend': {
    config: {
      [CHAIN.MEGAETH]: {
        start: '2026-03-13',
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0x81D5D25ea81b72E546fC71B5bAa8B059eF0dA702',
            dataProvider: '0xfCaE4E9Acb1E5C78aa699d43c5cc0eAC5399E754',
          },
        ],
      },
      [CHAIN.HYPERLIQUID]: {
        start: '2025-10-27',
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0xb61218d3efE306f7579eE50D1a606d56bc222048',
            dataProvider: '0xa8Ca6a4A485485910aA4023b9963Dfd2f3A5aeb0',
          },
        ],
      },
    },
  },
  'edel': {
    config: {
      [CHAIN.ETHEREUM]: {
        start: '2026-03-13',
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0x3EEeB3cd20f844a578807fc457388Ceb9A67fAa6',
            dataProvider: '0xf3A3F900151c092007FD495ABf3f0f6162A37501',
          },
        ],
      },
    },
  },
  'zona': {
    config: {
      [CHAIN.PHAROS]: {
        start: '2026-04-28',
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0xda464e68208A3083Eb65FE5c522a72AeD1C1372a',
            dataProvider: '0xA91424C666193C2b2fb684E25dEadf03B333f49A',
          },
        ],
      },
    },
  },
  'kaskad': {
    config: {
      [CHAIN.IGRA]: {
        start: '2026-05-16',
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0x1Fc4f91E99eFDC90c4B2B8F69fE0b4BFd819a330',
            dataProvider: '0xFEaD8E14e58ecF72B5cD585458f07523F173E2F4',
          },
        ],
      },
    },
  },
  'velkonix': {
    config: {
      [CHAIN.MEGAETH]: {
        start: '2026-05-16',
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0x202FC1FEf70C8a7001f1579518e9288A547C12Ee',
            dataProvider: '0x6da56B769B42952CACA18D37Feda3015FDB2fE67',
          },
        ],
      },
    },
  },
  'oter-fi': {
    config: {
      [CHAIN.ROBINHOOD]: {
        start: '2026-09-04',
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0x127797f6dBBD03bDDA09A70a8347dcfd1CF598B9',
            dataProvider: '0xD95D42BAd744821af78da755C6fC012f10ad1824',
          },
        ],
      },
    },
  },
  // RNT Lend: Reental's Aave V3 fork, borrow USDT0/USDC against Reental property tokens
  'rnt-lend': {
    config: {
      [CHAIN.POLYGON]: {
        start: '2024-10-30', // pool proxy created in block 63679510, tx 0x30a6c77d72229baf4a26a575d5d2c1f66ea2494cb065c847d2067dd1f9b29f58
        pools: [
          {
            version: 3,
            lendingPoolProxy: '0x67dC8037Db6309Dd5571D82c65F5f593F7da1505', // returned by PoolAddressesProvider 0x717c2a6fa0820b04b9d4793daca33a229aec85ca getPool()
            // Source: https://github.com/DefiLlama/DefiLlama-Adapters/blob/main/projects/rnt-lend/index.js
            dataProvider: '0x5542ac41138f6a52a13c644f1db56bada71a4021',
            useNormalizedIncome: true,
          },
        ],
      },
    },
    global: {
      pullHourly: true,
      methodology: {
        Fees: 'Estimated borrowing fees, including supplier flashloan earnings, plus liquidation bonuses and the separately recorded protocol share of flashloan premiums; unpriced collateral bonuses are excluded from USD totals.',
        Revenue: 'Estimated reserve-factor share of borrowing fees, plus the protocol shares of liquidation bonuses and flashloan premiums; unpriced collateral bonuses are excluded from USD totals.',
        SupplySideRevenue: 'Liquidity-index earnings for suppliers, including their flashloan premiums, and liquidation bonuses retained by liquidators; unpriced collateral bonuses are excluded from USD totals.',
        ProtocolRevenue: 'Estimated reserve-factor share of borrowing fees and the protocol shares of liquidation bonuses and flashloan premiums; unpriced collateral bonuses are excluded from USD totals.',
      },
      breakdownMethodology: {
        Fees: {
          [METRIC.BORROW_INTEREST]: 'Opening aToken supply multiplied by relative liquidity-index growth, grossed up by the opening reserve factor; includes supplier flashloan earnings.',
          [METRIC.LIQUIDATION_FEES]: 'Liquidation bonuses, paid in the seized collateral. Reental property tokens have no market price, so bonuses paid in them are not valued.',
          [METRIC.FLASHLOAN_FEES]: 'Protocol share of flashloan premiums. The suppliers\' share accrues to the liquidity index and is already counted in borrow interest.',
        },
        Revenue: {
          [METRIC.BORROW_INTEREST]: 'Estimated interest less supplier index earnings, using the reserve factor at the start of the window.',
          [METRIC.LIQUIDATION_FEES]: 'Liquidation protocol fee share of liquidation bonuses.',
          [METRIC.FLASHLOAN_FEES]: 'Protocol share of flashloan premiums.',
        },
        SupplySideRevenue: {
          [METRIC.BORROW_INTEREST]: 'Opening aToken supply multiplied by relative liquidity-index growth, including supplier flashloan earnings.',
          [METRIC.LIQUIDATION_FEES]: 'Liquidation bonuses kept by liquidators.',
        },
        ProtocolRevenue: {
          [METRIC.BORROW_INTEREST]: 'Reserve factor share of borrow interest kept by the RNT Lend treasury.',
          [METRIC.LIQUIDATION_FEES]: 'Liquidation protocol fee share kept by the RNT Lend treasury.',
          [METRIC.FLASHLOAN_FEES]: 'Protocol share of flashloan premiums kept by the RNT Lend treasury.',
        },
      },
    },
  },
  // SiO2 Finance: Aave V2 fork on Astar. Addresses provider registry 0x9D8bB85b1c728f69672923dD4A0209EC8b75EFda from the sio2
  // TVL adapter (DefiLlama-Adapters registries/aave.js); pool is its provider's getLendingPool(), data provider its getAddress(0x01).
  // Pool proxy deployed in block 1585582 (2022-08-06)
  'sio2': {
    config: {
      [CHAIN.ASTAR]: {
        start: '2022-08-06',
        pools: [{
          version: 2,
          lendingPoolProxy: '0x4df48B292C026f0340B60C582f58aa41E09fF0de',
          dataProvider: '0x0Ba94b054424BADCbb18f049e19aA90Ef2b274b8',
        }],
      },
    },
  },
  // Aave Arc: permissioned Aave V2 market on Ethereum. Data provider from the aave-arc TVL adapter (DefiLlama-Adapters registries/aave.js);
  // pool is its ADDRESSES_PROVIDER().getLendingPool(), deployed in block 13431462 (2021-10-16).
  // deadFrom: no reserve has had any debt or been touched since the last WETH update on 2024-02-06
  'aave-arc': {
    config: {
      [CHAIN.ETHEREUM]: {
        start: '2021-10-16',
        deadFrom: '2024-02-07',
        pools: [{
          version: 2,
          lendingPoolProxy: '0x37D7306019a38Af123e4b245Eb6C28AF552e0bB0',
          dataProvider: '0x71B53fC437cCD988b1b89B1D4605c3c3d0C810ea',
        }],
      },
    },
  },
}

const aaveProtocols = Object.fromEntries(
  Object.entries(aaveProtocolConfigs).map(([name, { config, global }]) => [name, aaveAdapter(config, global)])
)

export const { protocolList, getAdapter } = createFactoryExports(aaveProtocols)
