import { Balances, ChainApi } from "@defillama/sdk";
import { encodeBytes32String } from "ethers";
import { FetchOptions, FetchResultV2, SimpleAdapter } from "../../adapters/types";
import ADDRESSES from "../../helpers/coreAssets.json";
import { METRIC } from "../../helpers/metrics";
import { GearboxAbis, GearboxConfigs, IGearboxService } from "./configs";

const ONE_ETHER_IN_WEI = 1e18
const ONE_RAY_IN_WEI = 1e27
const PERCENTAGE_FACTOR = 1e4
const SECONDS_PER_YEAR = 365 * 24 * 60 * 60
const REPAY_PROFIT = 'Performance Profit'
const REPAY_PROFIT_TO_CURATORS = 'Performance Profit To Curators'
// same address on every chain: https://github.com/Gearbox-protocol/sdk/blob/master/src/onchain/constants/address-provider.ts
const ADDRESS_PROVIDER = '0xF7f0a609BfAb9a0A98786951ef10e5FE26cC1E38'

interface GearboxBalances {
  dailyFees: Balances;
  dailyRevenue: Balances;
  dailyProtocolRevenue: Balances;
  dailySupplySideRevenue: Balances;
}

interface GearboxPool extends IGearboxService {
  token: string;
  daoShare: number;
}

async function getDeployedPools(options: FetchOptions, services: Array<IGearboxService>, tokenAbi: string): Promise<Array<GearboxPool>> {
  const tokens = await options.fromApi.multiCall({ abi: tokenAbi, calls: services.map(service => service.pool), permitFailure: true })
  return services.map((service, i) => ({ ...service, token: tokens[i], daoShare: 1 })).filter(pool => pool.token)
}

async function getProviderAddress(api: ChainApi, key: string): Promise<string> {
  const address = await api.call({ target: ADDRESS_PROVIDER, abi: GearboxAbis.ProviderAddress, params: [encodeBytes32String(key), 0], permitFailure: true })
  return address ?? ADDRESSES.null
}

async function getDaoShares(api: ChainApi, pools: Array<string>): Promise<Array<number>> {
  const daoTreasury = await getProviderAddress(api, 'TREASURY')
  const splitters = await api.multiCall({ abi: 'address:treasury', calls: pools })
  const poolSplits = await api.multiCall({ abi: GearboxAbis.PoolSplit, calls: pools.map((pool, i) => ({ target: splitters[i], params: [pool] })) })
  const defaultSplits = await api.multiCall({ abi: GearboxAbis.DefaultSplit, calls: splitters })
  return poolSplits.map((poolSplit, i) => {
    const { receivers, proportions } = poolSplit.initialized ? poolSplit : defaultSplits[i]
    const daoIndex = receivers.findIndex((receiver: string) => receiver.toLowerCase() === daoTreasury.toLowerCase())
    return daoIndex === -1 ? 0 : Number(proportions[daoIndex]) / PERCENTAGE_FACTOR
  })
}

async function getV31Pools({ api, fromApi }: FetchOptions): Promise<Array<GearboxPool>> {
  const factory = await getProviderAddress(fromApi, 'MARKET_CONFIGURATOR_FACTORY')
  if (factory === ADDRESSES.null) return []
  const configurators = await fromApi.call({ target: factory, abi: 'address[]:getMarketConfigurators' })
  const shutdownConfigurators = await fromApi.call({ target: factory, abi: 'address[]:getShutdownMarketConfigurators' })
  const registers = await fromApi.multiCall({ abi: 'address:contractsRegister', calls: [...configurators, ...shutdownConfigurators] })
  const activePools = await fromApi.multiCall({ abi: 'address[]:getPools', calls: registers })
  const shutdownPools = await fromApi.multiCall({ abi: 'address[]:getShutdownPools', calls: registers })
  const pools: Array<string> = [...activePools, ...shutdownPools].flat()

  const tokens = await api.multiCall({ abi: 'address:asset', calls: pools })
  const daoShares = await getDaoShares(api, pools)
  return pools.map((pool, i) => ({ version: 3, pool, token: tokens[i], daoShare: daoShares[i] }))
}

function addBorrowInterest(balances: GearboxBalances, token: string, interest: number, interestFeeRate: number) {
  const interestFee = interest * interestFeeRate
  balances.dailyFees.add(token, interest, METRIC.BORROW_INTEREST)
  balances.dailySupplySideRevenue.add(token, interest - interestFee, METRIC.BORROW_INTEREST)
  balances.dailyRevenue.add(token, interestFee, METRIC.BORROW_INTEREST)
  balances.dailyProtocolRevenue.add(token, interestFee, METRIC.BORROW_INTEREST)
}

async function addRepayProfit(options: FetchOptions, balances: GearboxBalances, pools: Array<GearboxPool>, uncoveredLossAbi: string) {
  const { maxBlockRange } = GearboxConfigs[options.chain]
  const logOptions = { targets: pools.map(pool => pool.pool), entireLog: true, parseLog: true, maxBlockRange }
  const [repayLogs, uncoveredLossLogs] = await Promise.all([
    options.getLogs({ eventAbi: GearboxAbis.PoolRepay, ...logOptions }),
    options.getLogs({ eventAbi: uncoveredLossAbi, ...logOptions }),
  ])
  const poolByAddress = Object.fromEntries(pools.map(pool => [pool.pool.toLowerCase(), pool]))
  const addTreasuryProfit = (poolAddress: string, profit: number) => {
    const { token, daoShare } = poolByAddress[poolAddress.toLowerCase()]
    balances.dailyFees.add(token, profit, REPAY_PROFIT)
    balances.dailyRevenue.add(token, profit * daoShare, REPAY_PROFIT)
    balances.dailyProtocolRevenue.add(token, profit * daoShare, REPAY_PROFIT)
    balances.dailySupplySideRevenue.add(token, profit * (1 - daoShare), REPAY_PROFIT_TO_CURATORS)
  }
  for (const { address, args } of repayLogs) addTreasuryProfit(address, Number(args.profit) - Number(args.loss))
  for (const { address, args } of uncoveredLossLogs) {
    const { token } = poolByAddress[address.toLowerCase()]
    addTreasuryProfit(address, Number(args.loss))
    balances.dailyFees.add(token, -Number(args.loss), METRIC.BORROW_INTEREST)
    balances.dailySupplySideRevenue.add(token, -Number(args.loss), METRIC.BORROW_INTEREST)
  }
}

async function processV2Services(options: FetchOptions, balances: GearboxBalances, services: Array<IGearboxService>) {
  const pools = await getDeployedPools(options, services, 'address:underlyingToken')
  if (!pools.length) return
  const targets = pools.map(pool => pool.pool)

  const dieselTokens = await options.api.multiCall({ abi: 'address:dieselToken', calls: targets })
  const fees = await options.api.multiCall({ abi: GearboxAbis.CreditManagerFees, calls: pools.map(pool => pool.creditManager as string) })
  const dieselSupplies = await options.api.multiCall({ abi: 'uint256:totalSupply', calls: dieselTokens })
  const dieselPrices = await options.api.multiCall({
    abi: 'function fromDiesel(uint256) view returns (uint256)',
    calls: targets.map(target => ({ target, params: [String(ONE_ETHER_IN_WEI)] })),
  })
  const indexBefore = await options.fromApi.multiCall({ abi: 'uint256:_cumulativeIndex_RAY', calls: targets })
  const indexAfter = await options.toApi.multiCall({ abi: 'uint256:_cumulativeIndex_RAY', calls: targets })

  pools.forEach(({ token }, i) => {
    const totalTokenBalance = Number(dieselSupplies[i]) * Number(dieselPrices[i]) / ONE_ETHER_IN_WEI
    const interest = (Number(indexAfter[i]) - Number(indexBefore[i])) * totalTokenBalance / ONE_RAY_IN_WEI
    addBorrowInterest(balances, token, interest, Number(fees[i].feeInterest) / PERCENTAGE_FACTOR)
  })

  await addRepayProfit(options, balances, pools, GearboxAbis.PoolUncoveredLossV2)
}

async function processV3Services(options: FetchOptions, balances: GearboxBalances, services: Array<IGearboxService>) {
  const pools = [...await getDeployedPools(options, services, 'address:asset'), ...await getV31Pools(options)]
  if (!pools.length) return
  const targets = pools.map(pool => pool.pool)

  const borrowed = await options.api.multiCall({ abi: 'uint256:totalBorrowed', calls: targets })
  const borrowRates = await options.api.multiCall({ abi: 'uint256:baseInterestRate', calls: targets })
  const yearlyQuotaInterest = await options.api.multiCall({ abi: 'uint256:quotaRevenue', calls: targets })
  const yearFraction = (options.toTimestamp - options.fromTimestamp) / SECONDS_PER_YEAR

  pools.forEach(({ token }, i) => {
    const yearlyBaseInterest = Number(borrowed[i]) * Number(borrowRates[i]) / ONE_RAY_IN_WEI
    const lenderInterest = (yearlyBaseInterest + Number(yearlyQuotaInterest[i])) * yearFraction
    balances.dailyFees.add(token, lenderInterest, METRIC.BORROW_INTEREST)
    balances.dailySupplySideRevenue.add(token, lenderInterest, METRIC.BORROW_INTEREST)
  })

  await addRepayProfit(options, balances, pools, GearboxAbis.PoolUncoveredLossV3)
}

async function fetch(options: FetchOptions): Promise<FetchResultV2> {
  const balances: GearboxBalances = {
    dailyFees: options.createBalances(),
    dailyRevenue: options.createBalances(),
    dailyProtocolRevenue: options.createBalances(),
    dailySupplySideRevenue: options.createBalances(),
  }
  const { services } = GearboxConfigs[options.chain]

  await processV2Services(options, balances, services.filter(service => service.version === 2))
  await processV3Services(options, balances, services.filter(service => service.version === 3))

  return { ...balances, dailyHoldersRevenue: 0 }
}

const methodology = {
  Fees: 'Borrow interest paid by borrowers, plus the interest cut and liquidation fees Gearbox takes when credit accounts repay or are liquidated, net of the bad-debt losses it covers.',
  Revenue: 'Interest cut and liquidation fees that go to the Gearbox DAO treasury when credit accounts repay or are liquidated, net of the bad-debt losses it covers. Excludes the share of V3.1 market curators.',
  SupplySideRevenue: 'Borrow interest paid to passive lenders, minus bad-debt losses not covered by Gearbox, plus the share of the interest cut and liquidation fees that goes to V3.1 market curators.',
  ProtocolRevenue: 'Interest cut and liquidation fees that go to the Gearbox DAO treasury when credit accounts repay or are liquidated, net of the bad-debt losses it covers. Excludes the share of V3.1 market curators.',
  HoldersRevenue: 'No revenue share to GEAR token holders.',
}

const revenueBreakdown = {
  [METRIC.BORROW_INTEREST]: 'Share of V2 borrow interest collected by the Gearbox treasury.',
  [REPAY_PROFIT]: 'Interest cut and liquidation fees paid to the Gearbox DAO treasury, net of the bad-debt losses it covers.',
}

const breakdownMethodology = {
  Fees: {
    [METRIC.BORROW_INTEREST]: 'Interest paid by borrowers on all credit accounts, minus bad-debt losses passed to lenders.',
    [REPAY_PROFIT]: 'Interest cut and liquidation fees taken when credit accounts repay or are liquidated, net of the bad-debt losses covered from them.',
  },
  SupplySideRevenue: {
    [METRIC.BORROW_INTEREST]: 'Interest paid by credit accounts to passive lenders, minus bad-debt losses passed to them.',
    [REPAY_PROFIT_TO_CURATORS]: 'Share of the interest cut and liquidation fees that V3.1 markets pay to their curators, net of bad-debt losses.',
  },
  Revenue: revenueBreakdown,
  ProtocolRevenue: revenueBreakdown,
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  methodology,
  breakdownMethodology,
  fetch,
  adapter: Object.fromEntries(Object.entries(GearboxConfigs).map(([chain, config]) => [chain, { start: config.start }])),
  // bad debt on repayment is a realized loss: it lowers treasury revenue, or lender interest when the treasury cannot cover it
  allowNegativeValue: true,
}

export default adapter;
