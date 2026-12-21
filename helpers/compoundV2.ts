import ADDRESSES from './coreAssets.json'
import { BaseAdapter, FetchOptions, IJSON, SimpleAdapter } from "../adapters/types";
import * as sdk from "@defillama/sdk";
import { METRIC } from './metrics';
import { cache } from "@defillama/sdk";
import { collectNamedSymbols } from './insolventMarkets';
import { CHAIN } from './chains';

const LiquidateBorrowEvent = 'event LiquidateBorrow(address liquidator, address borrower, uint256 repayAmount, address cTokenCollateral, uint256 seizeTokens)'

// BSquared's public RPCs cap eth_getLogs at 1000 blocks and return the JSON-RPC error over HTTP
// 400, which the SDK does not narrow on; its 2s blocks put an hourly window (~1800 blocks) over
// that cap, so split the range here.
const LIQUIDATION_LOG_BLOCK_RANGE: Record<string, number> = {
  [CHAIN.BSQUARED]: 1000,
}

const comptrollerABI = {
  underlying: "address:underlying",
  getAllMarkets: "address[]:getAllMarkets",
  accrueInterest: "event AccrueInterest(uint256 cashPrior,uint256 interestAccumulated,uint256 borrowIndex,uint256 totalBorrows)",
  reserveFactor: "uint256:reserveFactorMantissa",
  exchangeRateStored: "uint256:exchangeRateStored",
  totalSupply: "uint256:totalSupply",
};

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

export async function getFees(market: string, { createBalances, api, getLogs, }: FetchOptions, {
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

  return { dailyFees, dailyRevenue }
}

/**
 * Calculates daily borrow fees and protocol revenue for Compound V2 pools
 * using exchange rate progression across the time window.
 *
 * In Compound V2, borrow interest increases exchangeRateStored for pool
 * suppliers after deducting the protocol reserve factor. This helper measures
 * the underlying asset growth across blocks and reconstructs the gross
 * borrow interest (dailyFees) and protocol reserve cut (dailyRevenue).
 *
 * @param market - The Comptroller contract address
 * @param options - FetchOptions providing block range APIs and balance builders
 * @param extra - Optional parameters including custom balances, ABIs, and market blacklists
 * @returns Object containing dailyFees and dailyRevenue Balances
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
  
  const marketExchangeRatesBefore = await fromApi.multiCall({ calls: markets, abi: comptrollerABI.exchangeRateStored, });
  const marketExchangeRatesAfter = await toApi.multiCall({ calls: markets, abi: comptrollerABI.exchangeRateStored, });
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

  return { dailyFees, dailyRevenue }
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

interface CompoundV2ExportOptions {
  start?: string | IJSON<string>;
  deadFrom?: string | IJSON<string>;
  blacklists?: Array<string>;
  useExchangeRate?: boolean;
  protocolRevenueRatio?: number;
  holdersRevenueRatio?: number;
  methodology?: string | IJSON<string>;
  breakdownMethodology?: Record<string, string | IJSON<string>>;
}

export function compoundV2Export(config: IJSON<string>, exportOptions?: CompoundV2ExportOptions) {
  const exportObject: BaseAdapter = {}
  let starts: IJSON<string> = {}
  let deadFroms: IJSON<string> = {}
  if (typeof exportOptions?.start === 'object')  starts = exportOptions.start
  if (typeof exportOptions?.deadFrom === 'object')  deadFroms = exportOptions.deadFrom

  Object.entries(config).map(([chain, market]) => {
    exportObject[chain] = {
      start: starts[chain],
      deadFrom: deadFroms[chain],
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

        const { dailyFees, dailyRevenue } = exportOptions && exportOptions.useExchangeRate 
          ? await getFeesUseExchangeRates(market, options, {
            blacklists,
          }) 
          : await getFees(market, options, { blacklists })
        const dailyProtocolRevenue = exportOptions && exportOptions.protocolRevenueRatio !== undefined ? dailyRevenue.clone(exportOptions.protocolRevenueRatio) : undefined
        const dailyHoldersRevenue = exportOptions && exportOptions.holdersRevenueRatio !== undefined ? dailyRevenue.clone(exportOptions.holdersRevenueRatio) : undefined
        const dailySupplySideRevenue = options.createBalances()
        dailySupplySideRevenue.addBalances(dailyFees)
        Object.entries(dailyRevenue.getBalances()).forEach(([token, balance]) => {
          dailySupplySideRevenue.addTokenVannila(token, Number(balance) * -1, METRIC.BORROW_INTEREST)
        })
        return { dailyFees, dailyRevenue, dailySupplySideRevenue, dailyProtocolRevenue, dailyHoldersRevenue }
      }),
    }
  })
  return {
    start: typeof exportOptions?.start === 'string' ? exportOptions.start :  undefined,
    adapter: exportObject,
    version: 2,
    pullHourly: true,
    methodology: exportOptions && exportOptions.methodology ? exportOptions.methodology : {
      Fees: "Total interest paid by borrowers",
      Revenue: "Protocol and holders share of interest",
      ProtocolRevenue: "Protocol's share of interest into treasury",
      HoldersRevenue: "Share of interest into protocol governance token holders.",
      SupplySideRevenue: "Interest paid to lenders in liquidity pools"
    },
    breakdownMethodology: exportOptions && exportOptions.breakdownMethodology ? exportOptions.breakdownMethodology : {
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

        for (const cToken of cTokens) {
          const events: any[] = await options.getLogs({
            target: cToken,
            eventAbi: LiquidateBorrowEvent,
            maxBlockRange: LIQUIDATION_LOG_BLOCK_RANGE[chain],
          })
          if (events.length === 0) continue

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
