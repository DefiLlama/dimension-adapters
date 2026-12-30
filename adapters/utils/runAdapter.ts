import * as sdk from '@defillama/sdk';
import { Balances, ChainApi, elastic, getEventLogs, getProvider } from '@defillama/sdk';
import * as _env from '../../helpers/env';
import { getBlock } from "../../helpers/getBlock";
import { getUniqStartOfTodayTimestamp } from '../../helpers/getUniSubgraphVolume';
import { getDateString } from '../../helpers/utils';
import { accumulativeKeySet, BaseAdapter, BaseAdapterChainConfig, ChainBlocks, FetchGetLogsOptions, FetchOptions, FetchResponseValue, FetchV2, SimpleAdapter } from '../types';
import { CHAIN } from '../../helpers/chains';

// to trigger inclusion of the env.ts file
const _include_env = _env.getEnv('BITLAYER_RPC')

const ONE_DAY_IN_SECONDS = 60 * 60 * 24

function getUnixTimeNow() {
  return Math.floor(Date.now() / 1000)
}

// the sdk throws a plain object without a message when every RPC fails; url paths are cut because they can hold API keys
function getErrorMessage(error: any): string {
  if (!error?.llamaRPCError) return String(error?.message ?? error)
  return sdk.util.formError(error).message.replace(/(https?:\/\/[^\/\s]+)\/\S*/g, '$1')
}

function genUID(length: number = 10): string {
  const characters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
  let result = ''
  for (let i = 0; i < length; i++) {
    result += characters.charAt(Math.floor(Math.random() * characters.length))
  }
  return result
}

function roundValue(value: any): number {
  const num = Number(value)
  const abs = Math.abs(num)
  if (abs < 1) return +num.toFixed(4)
  if (abs < 10) return +num.toFixed(2)
  return +num.toFixed(0)
}

// const adapterRunResponseCache = {} as any

export async function setModuleDefaults(module: SimpleAdapter) {
  const { chains = [], fetch, start, runAtCurrTime } = module
  const rootConfig: any = {}

  if (fetch) rootConfig.fetch = fetch
  if (start) rootConfig.start = start
  if (runAtCurrTime) rootConfig.runAtCurrTime = runAtCurrTime

  if (!module._randomUID) module._randomUID = genUID(10)

  let adapterObject: BaseAdapter = module.adapter || {}
  module.adapter = adapterObject

  if (!module.version) module.version = 1 // default to version 1
  module.runAtCurrTime = runAtCurrTime ?? Object.values(adapterObject).some((c: BaseAdapterChainConfig) => c.runAtCurrTime)

  if (!Array.isArray(chains))
    throw new Error(`Chains should be an array, got ${typeof chains} instead`)

  Object.keys(adapterObject).filter(chain => !chains.includes(chain)).forEach(chain => chains.push(chain))

  for (const cConfig of chains) {

    if (typeof cConfig === 'string') {
      setChainConfig(cConfig, rootConfig)
    } else if (Array.isArray(cConfig)) {
      const [chain, chainConfig] = cConfig
      if (typeof chain !== 'string' || typeof chainConfig !== 'object')
        throw new Error(`Invalid chain config: ${cConfig}`)
      setChainConfig(chain, { ...rootConfig, ...chainConfig })
    } else {
      throw new Error(`Invalid chain config: ${cConfig}`)
    }
  }

  // check if chain already has a given field before setting it, so we dont end up overwriting it with defaults
  function setChainConfig(chain: string, config: BaseAdapterChainConfig) {
    if (!adapterObject[chain]) adapterObject[chain] = {}
    const chainConfigObject = adapterObject[chain] as BaseAdapterChainConfig

    for (const key of Object.keys(config)) {
      if (!chainConfigObject.hasOwnProperty(key))
        (chainConfigObject as any)[key] = (config as any)[key]
    }
  }

}

export function isHourlyAdapter(module: SimpleAdapter) {
  const adapterVersion = module.version
  const disablePullHourly = String(process.env.DISABLE_PULL_HOURLY) // for local testing purpose only
  return adapterVersion === 2 && (module as any).pullHourly === true && disablePullHourly !== 'true'
}

export function isPlainDateArg(rawTimeArg?: string) {
  return !!rawTimeArg && /^\d{4}-\d{2}-\d{2}$/.test(rawTimeArg)
}

type AdapterRunOptions = {
  deadChains?: Set<string>, // chains that are dead and should be skipped
  onlyChains?: Set<string>, // if set, run only these chains, used for chain level refills
  allowChainFailures?: boolean, // if true (needs withMetadata), a failing chain does not fail the run: its data is left out and it is listed in failedChains
  module: SimpleAdapter,
  endTimestamp: number,
  name?: string,
  isTest?: boolean, // we print run response to console in test mode
  withMetadata?: boolean, // if true, returns metadata with the response
  cacheResults?: boolean, // deprecated, if true, caches the results in adapterRunResponseCache
  runWindowInSeconds?: number, // time window for which the adapter should run, default is 1 day
  metadata?: {
    [key: string]: any
    adapterType?: string
    protocolName?: string
    name?: string
    id?: string
    runType?: string
    isHourlyAdapter?: boolean
  }
}

export default async function runAdapter(options: AdapterRunOptions) {
  const { module, name, isTest, metadata = {}, endTimestamp } = options
  if (!module) throw new Error('Module is not set')

  setModuleDefaults(module)

  // Count every http request made during the run (rpc per chain, indexer, subgraphs, fetchURL...) and
  // write the per-chain totals to the adapter-calls index when it settles, see sdk.callStats
  const callStatsMeta = {
    application: 'dimensions', type: 'protocol',
    name: name ?? metadata.name ?? 'unknown',
    id: metadata.id, adapterType: metadata.adapterType, runType: metadata.runType ?? (isTest ? 'test' : undefined),
    endTimestamp,
  }
  return sdk.callStats.run(callStatsMeta, () => _runAdapter(options), { print: isTest })
}

const startOfDayIdCache: { [key: string]: string } = {}

function getStartOfDayId(timestamp: number): string {
  if (!startOfDayIdCache[timestamp]) {
    startOfDayIdCache[timestamp] = '' + Math.floor(timestamp / 86400)
  }
  return startOfDayIdCache[timestamp]
}


async function _runAdapter({
  module, endTimestamp, name,
  isTest = false,
  withMetadata = false,
  deadChains = new Set(),
  onlyChains,
  allowChainFailures = false,
  runWindowInSeconds = ONE_DAY_IN_SECONDS,
  metadata = {},
}: AdapterRunOptions) {
  allowChainFailures = allowChainFailures && withMetadata
  const failedChains: { chain: string, error: string }[] = []
  const cleanCurrentDayTimestamp = endTimestamp
  const adapterVersion = module.version
  const moduleUID = module._randomUID
  // const isHourly = isHourlyAdapter(module)
  // const WINDOW_SECONDS = isHourly ? 60 * 60 : ONE_DAY_IN_SECONDS
  const WINDOW_SECONDS = runWindowInSeconds
  // hourly values are added together before the daily total is displayed
  const metricValue = WINDOW_SECONDS === 3600 ? Number : roundValue

  const chainBlocks: ChainBlocks = {} // we need it as it is used in the v1 adapters
  const { prefetch, allowNegativeValue = false, } = module
  let adapterObject = module.adapter
  if (!adapterObject)
    throw new Error('Adapter object is not set')

  if ((module as any).breakdown) throw new Error('Breakdown adapters are deprecated, migrate it to use simple adapter')
  const closeToCurrentTime = Math.trunc(Date.now() / 1000) - cleanCurrentDayTimestamp < 24 * 60 * 60 // 12 hours
  const chains = Object.keys(adapterObject)
  if (chains.some(c => !c) || chains.includes('undefined')) {
    throw new Error(`Invalid chain labels: ${chains.filter(c => !c || c === 'undefined').join(', ')}`)
  }

  const badChainNames = chains.filter(chain => !/^[a-z0-9_]+$/.test(chain));
  if (badChainNames.length) {
    throw new Error(`
    Invalid chain names: ${badChainNames.join(', ')}
    Chain names should only contain lowercase letters, numbers and underscores
    `)
  }

  const validStart = {} as {
    [chain: string]: {
      canRun: boolean,
      startTimestamp: number
      endTimestamp?: number
    }
  }
  await Promise.all(chains.map(setChainValidStart))

  // Run prefetch if provided
  let preFetchedResults: any = null;
  if (typeof prefetch === 'function') {
    const firstChain = chains.find(chain => validStart[chain]?.canRun && (!onlyChains || onlyChains.has(chain)));
    if (firstChain) {
      const options = await getOptionsObject({ timestamp: cleanCurrentDayTimestamp, chain: firstChain, chainBlocks, moduleUID, windowSize: WINDOW_SECONDS, });
      preFetchedResults = await prefetch(options);
    }
  }

  const aggregated = {} as any
  let breakdownByToken: any = {}
  let breakdownByLabelByChain: any = {}
  let breakdownByLabel: any = {}

  const response = await Promise.all(chains.filter(chain => {
    const res = validStart[chain]
    if (isTest && !res.canRun) {
      if (res.endTimestamp)
        console.log(`Skipping ${chain} because the adapter ended at ${new Date(res.endTimestamp! * 1e3).toUTCString()} \n\n`)
      else
        console.log(`Skipping ${chain} because the configured start time is ${new Date(res.startTimestamp * 1e3).toUTCString()} \n\n`)
    }
    if (onlyChains && !onlyChains.has(chain)) return false // chain level refill, skip chains that were not asked for
    return validStart[chain]?.canRun && !deadChains.has(chain)
  }).map(getChainResult))

  Object.entries(breakdownByToken).forEach(([chain, data]: any) => {
    if (typeof data !== 'object' || data === null || !Object.keys(data).length) delete breakdownByToken[chain]
  })

  if (Object.keys(breakdownByToken).length === 0) breakdownByToken = undefined
  if (Object.keys(breakdownByLabel).length === 0) breakdownByLabel = undefined
  if (Object.keys(breakdownByLabelByChain).length === 0) breakdownByLabelByChain = undefined

  // if the special chain_global metric is present, it holds the aggregated value for the metric, so we move it to the value field and remove it from the chains object to avoid double counting in the aggregated value
  if (chains.length > 1 && chains.includes(CHAIN.CHAIN_GLOBAL)) {
    Object.keys(aggregated).forEach(metricType => {
      const metricObject = aggregated[metricType]
      if (metricObject.chains[CHAIN.CHAIN_GLOBAL] !== undefined) {
        metricObject.value = metricObject.chains[CHAIN.CHAIN_GLOBAL]
        delete metricObject.chains[CHAIN.CHAIN_GLOBAL]
      }
    })
  }

  const adaptorRecordV2JSON: any = {
    aggregated,
    breakdownByLabel,
    breakdownByLabelByChain,
    timestamp: response.find(i => i?.timestamp)?.timestamp
  }


  if (withMetadata) return { response: response.filter(i => i), adaptorRecordV2JSON, breakdownByToken, failedChains }
  return response

  // a chain can fail after part of its data was added, take all of it out again
  function removeChainData(chain: string) {
    Object.entries(aggregated).forEach(([recordType, metric]: any) => {
      if (!(chain in metric.chains)) return
      delete metric.chains[chain]
      const values: number[] = Object.values(metric.chains)
      if (!values.length) delete aggregated[recordType]
      else metric.value = values.reduce((acc, value) => acc + value, 0)
    })
    delete breakdownByToken[chain]
    Object.entries(breakdownByLabelByChain).forEach(([recordType, labels]: any) => {
      Object.entries(labels).forEach(([label, chainValues]: any) => {
        if (!(chain in chainValues)) return
        delete chainValues[chain]
        const values: number[] = Object.values(chainValues)
        if (values.length) {
          breakdownByLabel[recordType][label] = values.reduce((acc, value) => acc + value, 0)
          return
        }
        delete labels[label]
        delete breakdownByLabel[recordType][label]
      })
      if (Object.keys(labels).length) return
      delete breakdownByLabelByChain[recordType]
      delete breakdownByLabel[recordType]
    })
  }

  async function getChainResult(chain: string) {
    const startTime = getUnixTimeNow()
    const metadata = {
      application: "dimensions",
      type: 'protocol-chain',
      name,
      chain,
      version: adapterVersion,
    }

    const fetchFunction = adapterObject![chain].fetch
    try {
      const options = await getOptionsObject({ timestamp: cleanCurrentDayTimestamp, chain, chainBlocks, moduleUID, windowSize: WINDOW_SECONDS, })
      if (preFetchedResults !== null) {
        options.preFetchedResults = preFetchedResults;
      }

      let result: any
      if (adapterVersion === 1) {
        // v1 fetch functions now take a single `options` arg (same shape as v2). Any adapter
        // still on the legacy (timestamp, chainBlocks, options) signature will break here,
        // which is intentional so the remaining un-migrated adapters surface.
        result = await (fetchFunction as FetchV2)(options);
        // v1 adapters may return their own `timestamp` (e.g. when reporting a previous day);
        // when absent we leave it unset and let the caller default it.
      } else if (adapterVersion === 2) {
        result = await (fetchFunction as FetchV2)(options);
        result.timestamp = options.toTimestamp
      } else {
        throw new Error(`Adapter version ${adapterVersion} not supported`)
      }
      const ignoreKeys = ['timestamp', 'block']
      const improbableValue = 2e11 // 200 billion

      // validate and inject missing record if any
      validateAdapterResult(result, module)

      // add missing metrics if need
      addMissingMetrics(chain, result)

      for (const [recordType, value] of Object.entries(result)) {
        if (ignoreKeys.includes(recordType)) continue;
        if (value === undefined || value === null) { // dont store undefined or null values
          delete result[recordType]
          continue;
        }
        // if (value === undefined || value === null) throw new Error(`Value: ${value} ${recordType} is undefined or null`)
        if (value instanceof Balances) {
          const { labelBreakdown, usdTvl, usdTokenBalances, rawTokenBalances } = await value.getUSDJSONs()
          // if (usdTvl > 1e6) value.debug()
          result[recordType] = usdTvl
          breakdownByToken[chain] = breakdownByToken[chain] || {}
          breakdownByToken[chain][recordType] = { usdTvl, usdTokenBalances, rawTokenBalances }

          if (labelBreakdown) {
            if (!breakdownByLabel[recordType]) breakdownByLabel[recordType] = {}
            if (!breakdownByLabelByChain[recordType]) breakdownByLabelByChain[recordType] = {}

            const aggData = breakdownByLabel[recordType]
            const breakData = breakdownByLabelByChain[recordType]

            for (let [label, labelValue] of Object.entries(labelBreakdown)) {
              labelValue = metricValue(labelValue)
              aggData[label] = (aggData[label] || 0) + labelValue
              if (!breakData[label]) breakData[label] = {}
              breakData[label][chain] = labelValue
            }
          }
        }

        result[recordType] = metricValue(result[recordType])
        if (!aggregated[recordType]) aggregated[recordType] = { value: 0, chains: {} }
        aggregated[recordType].value += result[recordType]
        aggregated[recordType].chains[chain] = result[recordType]

        let errorPartialString = `| ${chain}-${recordType}: ${value}`

        if (isNaN(result[recordType] as number)) throw new Error(`value is NaN ${errorPartialString}`)
        if (result[recordType] < 0 && !allowNegativeValue) throw new Error(`value is negative ${errorPartialString}`)
        if (result[recordType] > improbableValue) {
          let showError = accumulativeKeySet.has(recordType) ? result[recordType] > improbableValue * 10 : true
          if (showError)
            throw new Error(`value is too damn high ${errorPartialString}`)
        }
      }

      const endTime = getUnixTimeNow()
      await elastic.addRuntimeLog({ runtime: endTime - startTime, success: true, metadata, })

      return {
        chain,
        startTimestamp: validStart[chain].startTimestamp,
        ...result
      }
    } catch (error) {

      const endTime = getUnixTimeNow()

      try {
        await elastic.addErrorLog({ error, metadata, errorString: error?.toString(), } as any)
        await elastic.addRuntimeLog({ runtime: endTime - startTime, success: false, metadata, });

        (error as any).chain = chain
      } catch { }
      if (!allowChainFailures) throw error

      removeChainData(chain)
      failedChains.push({ chain, error: getErrorMessage(error).slice(0, 2000) })
      return undefined
    }
  }

  async function getOptionsObject({ timestamp, chain, chainBlocks, windowSize = ONE_DAY_IN_SECONDS, moduleUID = genUID(10) }: { timestamp: number, chain: string, chainBlocks: ChainBlocks, windowSize?: number, moduleUID?: string }): Promise<FetchOptions> {
    const withinTwoHours = Math.trunc(Date.now() / 1000) - timestamp < 24 * 60 * 60 // 24 hours
    const createBalances: () => Balances = () => {
      let _chain = chain
      // workaround for mismatch in chain names between dimensions repo and rest of the codebase
      switch (chain) {
        case 'bitlayer': _chain = 'btr'; break;
      }
      return new Balances({ timestamp: closeToCurrentTime ? undefined : timestamp, chain: _chain })
    }
    const toTimestamp = timestamp - 1
    const fromTimestamp = timestamp - windowSize
    // Consecutive windows tile by timestamp (this fromTimestamp === previous toTimestamp + 1), but
    // getBlock(fromTimestamp) and getBlock(previous toTimestamp) usually resolve to the same block, so
    // that block's logs were counted in both windows (every hourly slot on ethereum). Start this window
    // one block after the previous window's end block instead. Non-EVM chains return null, keep that.
    const getSnapshotBlock = () => getBlock(fromTimestamp - 1, chain)
    const getFromBlock = async () => {
      const previousToBlock = await getSnapshotBlock()
      return typeof previousToBlock === 'number' ? previousToBlock + 1 : previousToBlock
    }
    const getToBlock = async () => await getBlock(toTimestamp, chain, chainBlocks)
    const problematicChains = new Set(['sei',])

    const getLogs = async ({ target, targets, onlyArgs = true, fromBlock, toBlock, flatten = true, eventAbi, topics, topic, cacheInCloud = false, skipCacheRead = false, entireLog = false, skipIndexer, noTarget, ...rest }: FetchGetLogsOptions) => {


      if (problematicChains.has(chain)) throw new Error(`getLogs is disabled for ${chain} chain due to frequent timeouts`)

      fromBlock = fromBlock ?? await getFromBlock()
      toBlock = toBlock ?? await getToBlock()
      const requestCount = targets ? targets.length : 1
      if (api) api.addStat('logsRequests', requestCount)

      return getEventLogs({ ...rest, fromBlock, toBlock, chain, target, targets, onlyArgs, flatten, eventAbi, topics, topic, cacheInCloud, skipCacheRead, entireLog, skipIndexer, noTarget })
    }


    const streamLogs = async (params: Parameters<typeof sdk.indexer.getLogs>[0] & {
      targetsFilter?: string[] | Set<string>
    }) => {


      if (!sdk.indexer.supportedChainSet2.has(chain)) {
        throw new Error(`streamLogs is not supported for ${chain} chain`)
      }

      const origProcessor = params.processor
      let targetsFilter = params.targetsFilter

      if (Array.isArray(targetsFilter))
        targetsFilter = new Set(targetsFilter.map((t) => t.toLowerCase()))

      if (!params.hasOwnProperty('fromBlock')) params.fromBlock = await getFromBlock()
      if (!params.hasOwnProperty('toBlock')) params.toBlock = await getToBlock()
      if (!params.hasOwnProperty('all')) params.all = true
      if (!params.hasOwnProperty('clientStreaming')) params.clientStreaming = true
      if (!params.hasOwnProperty('collect')) params.collect = false
      if (!params.hasOwnProperty('onlyArgs') && !params.entireLog) params.onlyArgs = true

      if (params.hasOwnProperty('processor')) params.processor = (chunk: any | any[]) => {
        let swapLogs = Array.isArray(chunk) ? chunk : [chunk]

        if (targetsFilter)
          swapLogs = swapLogs.filter((log) => targetsFilter!.has(log.address.toLowerCase()))


        origProcessor!(swapLogs)
      }


      const requestCount = params.targets ? params.targets.length : 1
      if (api) api.addStat('streamLogs', requestCount)

      return sdk.indexer.getLogs({ ...params, chain })
    }
    // we intentionally add a delay to avoid fetching the same block before it is cached
    // await randomDelay()

    let fromBlock, toBlock
    // we fetch current block and previous blocks only for evm chains/ chains we have RPC for
    if (getProvider(chain)) {
      fromBlock = await getSnapshotBlock()
      toBlock = await getToBlock()
    }
    const fromApi = new ChainApi({ chain, timestamp: fromTimestamp, block: fromBlock })
    const api = new ChainApi({ chain, timestamp: withinTwoHours ? undefined : timestamp, block: toBlock })
    const startOfDay = getUniqStartOfTodayTimestamp(new Date(toTimestamp * 1000))
    const startTimestamp = fromTimestamp
    const endTimestamp = toTimestamp + 1
    const getStartBlock = getFromBlock
    const getEndBlock = getToBlock
    const toApi = api

    api.getLogs = () => { throw new Error('api.getLogs is disabled, use getLogs from options object instead') }
    fromApi.getLogs = () => { throw new Error('fromApi.getLogs is disabled, use getLogs from options object instead') }

    return {
      createBalances,
      getBlock,
      toTimestamp,
      fromTimestamp,
      getFromBlock,
      getToBlock,
      getLogs,
      chain,
      fromApi,
      toApi,
      api,
      startOfDay,
      startTimestamp,
      endTimestamp,
      getStartBlock,
      getEndBlock,
      dateString: getDateString(startOfDay),
      moduleUID,
      startOfDayId: getStartOfDayId(startOfDay),
      streamLogs,
      metadata,
    }
  }

  // code for random 1-4 second delay
  async function randomDelay() {
    const delay = Math.floor(Math.random() * 4) + 1
    return new Promise((resolve) => setTimeout(resolve, delay * 1000))
  }

  async function setChainValidStart(chain: string) {
    // Run every window that ends after the configured start. The server passes an end
    // of D 23:59:59 (or HH:59:59 for hourly slices), so comparing against the window
    // start (end - window) skipped the start day itself and its first hour.
    const cleanPreviousDayTimestamp = cleanCurrentDayTimestamp - ONE_DAY_IN_SECONDS
    let _start = adapterObject![chain]?.start ?? 0
    // Use root-level deadFrom if set, otherwise use chain-specific deadFrom
    let _end = module.deadFrom ?? adapterObject![chain]?.deadFrom ?? 32503593600
    if (typeof _start === 'string') _start = new Date(_start).getTime() / 1000
    if (typeof _end === 'string') _end = new Date(_end).getTime() / 1000
    // if (_start === undefined) return;

    // Only check deadFrom if it's explicitly set (not undefined)
    if (_end !== undefined && typeof _end === 'number' && _end > 0 && _end < cleanPreviousDayTimestamp) {
      validStart[chain] = {
        canRun: false,
        startTimestamp: _start as number,
        endTimestamp: _end as number,
      }
      return;
    }

    if (typeof _start === 'number') {
      validStart[chain] = {
        canRun: _start < cleanCurrentDayTimestamp,
        startTimestamp: _start
      }
      return;
    }

    const defaultStart = Math.trunc(Date.now() / 1000)
    if (closeToCurrentTime) {// intentionally set to true to allow for backfilling
      validStart[chain] = {
        canRun: true,
        startTimestamp: defaultStart
      }
      return;
    }

    // if _start is an async function that returns timestamp
    const start = await (_start as any)().catch(() => {
      console.error(`Failed to get start time for ${name} ${adapterVersion} ${chain}`)
      return defaultStart
    })
    validStart[chain] = {
      canRun: typeof start === 'number' && start < cleanCurrentDayTimestamp,
      startTimestamp: start
    }
  }

}

function createBalanceFrom(options: { chain: string, timestamp: number | undefined, amount: FetchResponseValue }): Balances {
  const { chain, timestamp, amount } = options

  const balance = new Balances({ chain, timestamp })
  if (amount) {
    if (typeof amount === 'number' || typeof amount === 'string') {
      balance.addUSDValue(amount)
    } else {
      balance.addBalances(amount)
    }
  }
  return balance;
}

function subtractBalance(options: { balance: Balances, amount: FetchResponseValue }) {
  const { balance, amount } = options
  if (amount) {
    if (typeof amount === 'number' || typeof amount === 'string') {
      const otherBalance = createBalanceFrom({ chain: balance.chain, timestamp: balance.timestamp, amount })
      balance.subtract(otherBalance)
    } else {
      balance.subtract(amount)
    }
  }
}

function validateAdapterResult(result: any, module: any) {
  // validate metrics
  //  this is to ensure that we do this validation only for the new adapters
  if (result.dailyFees && result.dailyFees instanceof Balances && result.dailyFees.hasBreakdownBalances()) {
    // should include atleast SupplySideRevenue or ProtocolRevenue or Revenue
    if (!result.dailySupplySideRevenue && !result.dailyProtocolRevenue && !result.dailyRevenue && !module?.skipBreakdownValidation) {
      throw Error('found dailyFees record but missing all dailyRevenue, dailySupplySideRevenue, dailyProtocolRevenue records')
    }
  }
}

function addMissingMetrics(chain: string, result: any) {
  // add missing metrics for Balances which has breakdown labels only
  //  this is to ensure that we dont change behavior of existing adapters
  if (result.dailyFees && result.dailyFees instanceof Balances && result.dailyFees.hasBreakdownBalances()) {

    // if we have supplySideRevenue but missing revenue, add revenue = fees - supplySideRevenue
    if (result.dailySupplySideRevenue && result.dailyRevenue === undefined) {
      result.dailyRevenue = createBalanceFrom({ chain, timestamp: result.timestamp, amount: result.dailyFees })
      subtractBalance({ balance: result.dailyRevenue, amount: result.dailySupplySideRevenue })
    }

  }
}
