import ADDRESSES from './coreAssets.json'
import { BaseAdapter, FetchOptions, IJSON, SimpleAdapter } from "../adapters/types";
import * as sdk from "@defillama/sdk";
import { METRIC } from './metrics';
import { cache } from "@defillama/sdk";
import { collectNamedSymbols } from './insolventMarkets';
import { CHAIN } from './chains';

const LiquidateBorrowEvent = 'event LiquidateBorrow(address liquidator, address borrower, uint256 repayAmount, address cTokenCollateral, uint256 seizeTokens)'

// BSquared RPCs cap eth_getLogs at 1000 blocks
const maxLogBlockRange: Record<string, number> = {
  [CHAIN.BSQUARED]: 1000,
}

const comptrollerABI = {
  underlying: "address:underlying",
  getAllMarkets: "address[]:getAllMarkets",
  accrueInterest: "event AccrueInterest(uint256 cashPrior,uint256 interestAccumulated,uint256 borrowIndex,uint256 totalBorrows)",
  reserveFactor: "uint256:reserveFactorMantissa",
  exchangeRateStored: "uint256:exchangeRateStored",
  exchangeRateCurrent: "uint256:exchangeRateCurrent",
  totalSupply: "uint256:totalSupply",
  liquidationIncentive: "uint256:liquidationIncentiveMantissa",
  protocolSeizeShare: "uint256:protocolSeizeShareMantissa",
};

export const LIQUIDATION_FEES_TO_LIQUIDATORS = 'Liquidation Fees To Liquidators'

const emptyResult = (options: FetchOptions) => ({
  dailyFees: options.createBalances(),
  dailyRevenue: options.createBalances(),
  dailyProtocolRevenue: options.createBalances(),
  dailyHoldersRevenue: options.createBalances(),
  dailySupplySideRevenue: options.createBalances(),
})

// Resolves the symbols the cache names to cToken addresses on this comptroller. Matches the
// underlying's symbol first and the cToken's own symbol second, so a market whose underlying is the
// chain's native token is still found. Returns undefined when any named symbol has no match.
async function resolveMarketsBySymbol(market: string, namedSymbols: Array<string>, { api }: FetchOptions): Promise<Array<string> | undefined> {
  const markets: Array<string> = await api.call({ target: market, abi: comptrollerABI.getAllMarkets })
  const underlyings = await api.multiCall({ calls: markets, abi: comptrollerABI.underlying, permitFailure: true })
  const underlyingSymbols = await api.multiCall({
    calls: underlyings.map((underlying: string, index: number) => underlying ?? markets[index]),
    abi: 'string:symbol',
    permitFailure: true,
  })
  const marketSymbols = await api.multiCall({ calls: markets, abi: 'string:symbol', permitFailure: true })

  const wanted = new Set(namedSymbols.map(symbol => symbol.trim().toLowerCase()))
  const matched = new Set<string>()
  const listedMarkets: Array<string> = []
  markets.forEach((cToken, index) => {
    for (const symbol of [underlyingSymbols[index], marketSymbols[index]]) {
      const normalised = typeof symbol === 'string' ? symbol.trim().toLowerCase() : ''
      if (normalised && wanted.has(normalised)) {
        listedMarkets.push(String(cToken).toLowerCase())
        matched.add(normalised)
        return
      }
    }
  })
  if (matched.size !== wanted.size) {
    const unmatched = [...wanted].filter(symbol => !matched.has(symbol))
    sdk.log(`compoundV2: ${market} could not match listed market symbol(s) ${unmatched.join(', ')}, skipping the whole comptroller`)
    return undefined
  }
  return listedMarkets
}

export async function getFees(market: string, { createBalances, api, getLogs, chain }: FetchOptions, {
  dailyFees,
  dailyRevenue,
  abis = {},
  blacklists = [],
}: {
  dailyFees?: sdk.Balances,
  dailyRevenue?: sdk.Balances,
  abis?: any,
  blacklists?: Array<string>
}) {
  if (!dailyFees) dailyFees = createBalances()
  if (!dailyRevenue) dailyRevenue = createBalances()
  let markets = await api.call({ target: market, abi: comptrollerABI.getAllMarkets, })
  markets = markets.filter((m: string) => (!blacklists.length || !blacklists.includes(String(m).toLowerCase())))
  const underlyings = await api.multiCall({ calls: markets, abi: comptrollerABI.underlying, permitFailure: true, });
  underlyings.forEach((underlying, index) => {
    if (!underlying) underlyings[index] = ADDRESSES.null
  })
  const reserveFactors = await api.multiCall({ calls: markets, abi: abis.reserveFactor ?? comptrollerABI.reserveFactor, });
  const logs: any[] = (await getLogs({
    targets: markets,
    flatten: false,
    eventAbi: comptrollerABI.accrueInterest,
    maxBlockRange: maxLogBlockRange[chain],
  })).map((log: any, index: number) => {
    return log.map((i: any) => ({
      ...i,
      interestAccumulated: Number(i.interestAccumulated),
      marketIndex: index,
    }));
  }).flat()

  logs.forEach((log: any) => {
    const marketIndex = log.marketIndex;
    const underlying = underlyings[marketIndex]
    dailyFees!.add(underlying, log.interestAccumulated, METRIC.BORROW_INTEREST);
    dailyRevenue!.add(underlying, log.interestAccumulated * Number(reserveFactors[marketIndex]) / 1e18, METRIC.BORROW_INTEREST);
  })

  return { dailyFees, dailyRevenue, markets }
}

/**
 * Calculates daily borrow fees and protocol revenue for Compound V2 pools
 * using exchange rate progression across the time window.
 *
 * In Compound V2, borrow interest increases exchangeRateCurrent for pool
 * suppliers after deducting the protocol reserve factor. Reading
 * exchangeRateCurrent at both boundary blocks simulates accrual to each block,
 * so days without a market interaction do not show a false drop and catch-up
 * spike. This helper measures the underlying asset growth across blocks and
 * reconstructs the gross borrow interest (dailyFees) and protocol reserve cut
 * (dailyRevenue).
 *
 * @param market - The Comptroller contract address
 * @param options - FetchOptions providing block range APIs and balance builders
 * @param extra - Optional parameters including custom balances, ABIs, and market blacklists
 * @returns Object containing dailyFees and dailyRevenue Balances and the markets they cover
 */
export async function getFeesUseExchangeRates(market: string, { createBalances, api, fromApi, toApi, }: FetchOptions, {
  dailyFees,
  dailyRevenue,
  abis = {},
  blacklists = [],
}: {
  dailyFees?: sdk.Balances,
  dailyRevenue?: sdk.Balances,
  abis?: any,
  blacklists?: Array<string>,
}) {
  if (!dailyFees) dailyFees = createBalances()
  if (!dailyRevenue) dailyRevenue = createBalances()
  
  // filter out blacklists markets - cTokens
  let markets = await api.call({ target: market, abi: comptrollerABI.getAllMarkets, })
  markets = markets.filter((m: string) => (!blacklists || !blacklists.includes(String(m).toLowerCase())))
  
  const underlyings = await api.multiCall({ calls: markets, abi: comptrollerABI.underlying, permitFailure: true, });
  underlyings.forEach((underlying, index) => {
    if (!underlying) underlyings[index] = ADDRESSES.null
  })
  const reserveFactors = await api.multiCall({ calls: markets, abi: abis.reserveFactor ?? comptrollerABI.reserveFactor, });
  
  const marketExchangeRatesBefore = await fromApi.multiCall({ calls: markets, abi: comptrollerABI.exchangeRateCurrent, });
  const marketExchangeRatesAfter = await toApi.multiCall({ calls: markets, abi: comptrollerABI.exchangeRateCurrent, });
  const totalSupplies = await toApi.multiCall({ calls: markets, abi: comptrollerABI.totalSupply, });
  const underlyingDecimals = await toApi.multiCall({ calls: underlyings, abi: 'uint8:decimals', permitFailure: true });
  
  for (let i = 0; i < markets.length; i++) {
    const underlying = underlyings[i];
    const underlyingDecimal = Number(underlyingDecimals[i] ? underlyingDecimals[i] : 18);
    const reserveFactor = reserveFactors[i];
    const rateGrowth = Number(marketExchangeRatesAfter[i]) - Number(marketExchangeRatesBefore[i])
    if (rateGrowth > 0) {
      const mantissa = 18 + underlyingDecimal - 8
      const supplyInterestAccumulated = rateGrowth * Number(totalSupplies[i]) * (10 ** underlyingDecimal) / (10 ** mantissa) / 1e8
      // Reconstruct gross borrow interest from supply-side growth and active reserve factor.
      // Assumes reserve factor is constant across the window (governance updates are rare).
      const rf = Number(reserveFactor) / 1e18
      const grossInterestAccumulated = rf < 1 ? supplyInterestAccumulated / (1 - rf) : supplyInterestAccumulated
      const revenueAccumulated = grossInterestAccumulated * rf
      
      dailyFees!.add(underlying, grossInterestAccumulated, METRIC.BORROW_INTEREST);
      dailyRevenue!.add(underlying, revenueAccumulated, METRIC.BORROW_INTEREST);
    }
  }

  return { dailyFees, dailyRevenue, markets }
}

/** Adds the liquidation penalty: debt repaid x (liquidation incentive - 1), in the repaid token so a wrong collateral price cannot inflate it. */
export async function addLiquidationFees(comptroller: string, markets: string[], { api, getLogs, chain }: FetchOptions, { dailyFees, dailyRevenue, dailySupplySideRevenue }: {
  dailyFees: sdk.Balances,
  dailyRevenue: sdk.Balances,
  dailySupplySideRevenue: sdk.Balances,
}) {
  const logsPerMarket: any[][] = await getLogs({
    targets: markets,
    flatten: false,
    eventAbi: LiquidateBorrowEvent,
    maxBlockRange: maxLogBlockRange[chain],
  })
  const liquidations = logsPerMarket.flatMap((logs, index) => logs.map((log) => ({ repaidMarket: markets[index], seizedMarket: log.cTokenCollateral, repaid: Number(log.repayAmount) })))
  if (!liquidations.length) return

  const repaidMarkets = [...new Set(liquidations.map((liquidation) => liquidation.repaidMarket))]
  const seizedMarkets = [...new Set(liquidations.map((liquidation) => liquidation.seizedMarket))]
  const liquidationIncentive = await api.call({ target: comptroller, abi: comptrollerABI.liquidationIncentive }) / 1e18
  const underlyings = await api.multiCall({ calls: repaidMarkets, abi: comptrollerABI.underlying, permitFailure: true })
  // older cTokens have no protocol share, their liquidators keep the whole penalty
  const protocolSeizeShares = await api.multiCall({ calls: seizedMarkets, abi: comptrollerABI.protocolSeizeShare, permitFailure: true })
  const repaidTokens = Object.fromEntries(repaidMarkets.map((market, index) => [market, underlyings[index] ?? ADDRESSES.null]))
  const reserveShares = Object.fromEntries(seizedMarkets.map((market, index) => [market, Number(protocolSeizeShares[index] ?? 0) / 1e18]))

  liquidations.forEach(({ repaidMarket, seizedMarket, repaid }) => {
    const token = repaidTokens[repaidMarket]
    const penalty = repaid * (liquidationIncentive - 1)
    const toReserves = repaid * liquidationIncentive * reserveShares[seizedMarket]
    dailyFees.add(token, penalty, METRIC.LIQUIDATION_FEES)
    dailyRevenue.add(token, toReserves, METRIC.LIQUIDATION_FEES)
    dailySupplySideRevenue.add(token, penalty - toReserves, LIQUIDATION_FEES_TO_LIQUIDATORS)
  })
}

export function getFeesExport(market: string) {
  return (async (options: FetchOptions) => {
    const { dailyFees, dailyRevenue } = await getFees(market, options, {})
    const dailyHoldersRevenue = dailyRevenue
    const dailySupplySideRevenue = options.createBalances()
    dailySupplySideRevenue.addBalances(dailyFees)
    Object.entries(dailyRevenue.getBalances()).forEach(([token, balance]) => {
      dailySupplySideRevenue.addTokenVannila(token, Number(balance) * -1)
    })
    return { dailyFees, dailyRevenue, dailyHoldersRevenue, dailySupplySideRevenue }
  })
}

const interestMethodology = {
  methodology: {
    Fees: "Total interest paid by borrowers",
    Revenue: "Protocol and holders share of interest",
    ProtocolRevenue: "Protocol's share of interest into treasury",
    HoldersRevenue: "Share of interest into protocol governance token holders.",
    SupplySideRevenue: "Interest paid to lenders in liquidity pools"
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.BORROW_INTEREST]: 'Total interest paid by borrowers',
    },
    Revenue: {
      [METRIC.BORROW_INTEREST]: 'Share of borrow interest to treasury',
    },
    ProtocolRevenue: {
      [METRIC.BORROW_INTEREST]: 'Share of borrow interest to protocol',
    },
    HoldersRevenue: {
      [METRIC.BORROW_INTEREST]: 'Share of borrow interest to token holders',
    },
    SupplySideRevenue: {
      [METRIC.BORROW_INTEREST]: 'Borrow interest distributed to suppliers, lenders',
    },
  },
}

const liquidationFeesMethodology = {
  methodology: {
    Fees: "Total interest paid by borrowers and the penalties paid by liquidated borrowers.",
    Revenue: "Protocol and holders share of interest, and the part of liquidation penalties added to market reserves.",
    ProtocolRevenue: "Protocol's share of interest, and the part of liquidation penalties added to market reserves.",
    HoldersRevenue: "Share of interest and liquidation penalties paid to governance token holders, if any.",
    SupplySideRevenue: "Interest paid to lenders in liquidity pools, and the part of liquidation penalties paid to liquidators.",
  },
  breakdownMethodology: {
    Fees: {
      ...interestMethodology.breakdownMethodology.Fees,
      [METRIC.LIQUIDATION_FEES]: 'Collateral that liquidated borrowers lose above the debt repaid for them',
    },
    Revenue: {
      ...interestMethodology.breakdownMethodology.Revenue,
      [METRIC.LIQUIDATION_FEES]: 'Part of the seized collateral that the market adds to its reserves',
    },
    ProtocolRevenue: {
      ...interestMethodology.breakdownMethodology.ProtocolRevenue,
      [METRIC.LIQUIDATION_FEES]: 'Protocol share of the seized collateral that the market adds to its reserves',
    },
    HoldersRevenue: {
      ...interestMethodology.breakdownMethodology.HoldersRevenue,
      [METRIC.LIQUIDATION_FEES]: 'Token holders share, if any, of the seized collateral that the market adds to its reserves',
    },
    SupplySideRevenue: {
      ...interestMethodology.breakdownMethodology.SupplySideRevenue,
      [LIQUIDATION_FEES_TO_LIQUIDATORS]: 'Liquidation penalty left to liquidators after the part added to market reserves',
    },
  },
}

interface CompoundV2ExportOptions {
  start?: string | IJSON<string>;
  deadFrom?: IJSON<string>;
  blacklists?: Array<string>;
  useExchangeRate?: boolean;
  protocolRevenueRatio?: number;
  holdersRevenueRatio?: number;
  liquidationFees?: boolean; // count the liquidation penalty, enable per fork after checking its liquidations
  methodology?: string | IJSON<string>;
  breakdownMethodology?: Record<string, string | IJSON<string>>;
}

export function compoundV2Export(config: IJSON<string>, exportOptions?: CompoundV2ExportOptions) {
  const exportObject: BaseAdapter = {}
  let starts: IJSON<string> = {}
  const defaults = exportOptions?.liquidationFees ? liquidationFeesMethodology : interestMethodology
  if (typeof exportOptions?.start === 'object')  starts = exportOptions.start

  Object.entries(config).map(([chain, market]) => {
    exportObject[chain] = {
      start: starts[chain],
      deadFrom: exportOptions?.deadFrom?.[chain],
      fetch: (async (options: FetchOptions) => {
        const compoundInsolventMarketsCacheKey = `tvl-adapter-cache/cache/insolvent-markets/compound.json`;
        const insolventMarketsDetails = await cache.readCache(compoundInsolventMarketsCacheKey, { readFromR2Cache: true });
        const reasons = ['stuck', 'insolvent'].map(section => {
          const listed = (insolventMarketsDetails[section] ?? {})?.[options.chain] ?? {};
          const key = Object.keys(listed).find(item => item.toLowerCase() === market.toLowerCase());
          return key === undefined ? undefined : listed[key];
        });

        let blacklists = exportOptions?.blacklists ?? [];
        if (reasons.some(reason => reason !== undefined)) {
          // The cache names the offending cToken's underlying in a "SYMBOL: reason" shape, so drop
          // those markets and keep the rest of the comptroller. A reason we cannot read, or a symbol
          // we cannot find on this comptroller, still drops everything, as this did before.
          const namedSymbols = collectNamedSymbols(reasons);
          if (!namedSymbols?.length) return emptyResult(options);
          const listedMarkets = await resolveMarketsBySymbol(market, namedSymbols, options);
          if (!listedMarkets) return emptyResult(options);
          blacklists = [...blacklists, ...listedMarkets];
        }

        const { dailyFees, dailyRevenue, markets } = exportOptions && exportOptions.useExchangeRate 
          ? await getFeesUseExchangeRates(market, options, {
            blacklists,
          }) 
          : await getFees(market, options, { blacklists })
        const dailySupplySideRevenue = options.createBalances()
        dailySupplySideRevenue.addBalances(dailyFees)
        Object.entries(dailyRevenue.getBalances()).forEach(([token, balance]) => {
          dailySupplySideRevenue.addTokenVannila(token, Number(balance) * -1, METRIC.BORROW_INTEREST)
        })
        if (exportOptions?.liquidationFees) {
          await addLiquidationFees(market, markets, options, { dailyFees, dailyRevenue, dailySupplySideRevenue })
        }
        const dailyProtocolRevenue = exportOptions && exportOptions.protocolRevenueRatio !== undefined ? dailyRevenue.clone(exportOptions.protocolRevenueRatio) : undefined
        const dailyHoldersRevenue = exportOptions && exportOptions.holdersRevenueRatio !== undefined ? dailyRevenue.clone(exportOptions.holdersRevenueRatio) : undefined
        return { dailyFees, dailyRevenue, dailySupplySideRevenue, dailyProtocolRevenue, dailyHoldersRevenue }
      }),
    }
  })
  return {
    start: typeof exportOptions?.start === 'string' ? exportOptions.start :  undefined,
    adapter: exportObject,
    version: 2,
    pullHourly: true,
    methodology: exportOptions?.methodology ?? defaults.methodology,
    breakdownMethodology: exportOptions?.breakdownMethodology ?? defaults.breakdownMethodology,
  } as SimpleAdapter
}

export function compoundV2LiquidationsExport(
  config: { [chain: string]: { comptroller: string; start?: string; deadFrom?: string } },
  { pullHourly = true, ...otherRootOptions }: {
    pullHourly?: boolean
    [key: string]: any
  } = {},
): SimpleAdapter {
  const exportObject: BaseAdapter = {}

  Object.entries(config).forEach(([chain, { comptroller, start, deadFrom }]) => {
    exportObject[chain] = {
      fetch: async (options: FetchOptions) => {
        const dailyCollateralLiquidated = options.createBalances()

        const cTokens: string[] = await options.api.call({
          target: comptroller,
          abi: comptrollerABI.getAllMarkets,
        })

        const underlyings = await options.api.multiCall({
          abi: comptrollerABI.underlying,
          calls: cTokens,
          permitFailure: true,
        })

        const underlyingMap: Record<string, string> = {}
        for (let i = 0; i < cTokens.length; i++) {
          underlyingMap[cTokens[i].toLowerCase()] = underlyings[i] ?? ADDRESSES.null
        }

        const exchangeRates = await options.api.multiCall({
          abi: comptrollerABI.exchangeRateStored,
          calls: cTokens,
          permitFailure: true,
        })

        const exchangeRateMap: Record<string, bigint> = {}
        for (let i = 0; i < cTokens.length; i++) {
          if (exchangeRates[i]) {
            exchangeRateMap[cTokens[i].toLowerCase()] = BigInt(exchangeRates[i])
          }
        }

        if (cTokens.length) {
          const cTokenSet = new Set(cTokens.map((c: string) => c.toLowerCase()))
          const useTopicScan = !sdk.indexer.isIndexerEnabled(chain) && cTokens.length > 1
          const events: any[] = useTopicScan
            ? (await options.getLogs({
                noTarget: true,
                eventAbi: LiquidateBorrowEvent,
                maxBlockRange: maxLogBlockRange[chain],
                onlyArgs: false,
                allowParseFailure: true, // forks emit LiquidateBorrow with indexed args, which fails to decode against this ABI
              }))
                .filter((log: any) => cTokenSet.has(String(log.address).toLowerCase()))
                .map((log: any) => log.args)
            : await options.getLogs({
                targets: cTokens,
                eventAbi: LiquidateBorrowEvent,
                maxBlockRange: maxLogBlockRange[chain],
              })

          for (const event of events) {
            const collateralCToken = event.cTokenCollateral.toLowerCase()
            const collateralUnderlying = underlyingMap[collateralCToken]
            const exchangeRate = exchangeRateMap[collateralCToken]
            if (collateralUnderlying && exchangeRate) {
              const underlyingAmount = (BigInt(event.seizeTokens) * exchangeRate) / BigInt(1e18)
              dailyCollateralLiquidated.add(collateralUnderlying, underlyingAmount)
            }
          }
        }

        return { dailyCollateralLiquidated }
      },
      start,
      deadFrom,
    }
  })

  return {
    ...otherRootOptions,
    version: 2,
    pullHourly,
    adapter: exportObject,
    methodology: {
      CollateralLiquidated: 'Total USD value of collateral seized in LiquidateBorrow events, converted from cToken units to underlying via exchangeRateStored.',
    },
  } as SimpleAdapter
}
