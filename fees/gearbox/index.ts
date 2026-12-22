import { Balances } from "@defillama/sdk";
import { FetchOptions, FetchResultV2, SimpleAdapter } from "../../adapters/types";
import { METRIC } from "../../helpers/metrics";
import { GearboxAbis, GearboxConfigs, IGearboxService } from "./configs";

const ONE_ETHER_IN_WEI = 1e18
const ONE_RAY_IN_WEI = 1e27
const PERCENTAGE_FACTOR = 1e4
const INTEREST_FEE = 0.0025 // 0.25%
const REPAY_PROFIT = 'Performance Profit'

interface GearboxBalances {
  dailyFees: Balances;
  dailyRevenue: Balances;
  dailyProtocolRevenue: Balances;
  dailySupplySideRevenue: Balances;
}

interface GearboxPool extends IGearboxService {
  token: string;
}

async function getDeployedPools(options: FetchOptions, services: Array<IGearboxService>, tokenAbi: string): Promise<Array<GearboxPool>> {
  const tokens = await options.fromApi.multiCall({ abi: tokenAbi, calls: services.map(service => service.pool), permitFailure: true })
  return services.map((service, i) => ({ ...service, token: tokens[i] })).filter(pool => pool.token)
}

function addBorrowInterest(balances: GearboxBalances, token: string, interest: number, interestFeeRate: number) {
  const interestFee = interest * interestFeeRate
  balances.dailyFees.add(token, interest, METRIC.BORROW_INTEREST)
  balances.dailySupplySideRevenue.add(token, interest - interestFee, METRIC.BORROW_INTEREST)
  balances.dailyRevenue.add(token, interestFee, METRIC.BORROW_INTEREST)
  balances.dailyProtocolRevenue.add(token, interestFee, METRIC.BORROW_INTEREST)
}

async function addRepayProfit(options: FetchOptions, balances: GearboxBalances, pools: Array<GearboxPool>, uncoveredLossAbi: string) {
  const targets = pools.map(pool => pool.pool)
  const [repayEvents, uncoveredLossEvents] = await Promise.all([
    options.getLogs({ eventAbi: GearboxAbis.PoolRepay, targets, flatten: false }),
    options.getLogs({ eventAbi: uncoveredLossAbi, targets, flatten: false }),
  ])
  pools.forEach(({ token }, i) => {
    let treasuryProfit = 0
    for (const event of repayEvents[i]) treasuryProfit += Number(event.profit) - Number(event.loss)
    for (const event of uncoveredLossEvents[i]) treasuryProfit += Number(event.loss)
    balances.dailyFees.add(token, treasuryProfit, REPAY_PROFIT)
    balances.dailyRevenue.add(token, treasuryProfit, REPAY_PROFIT)
    balances.dailyProtocolRevenue.add(token, treasuryProfit, REPAY_PROFIT)
  })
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
  const pools = await getDeployedPools(options, services, 'address:asset')
  if (!pools.length) return
  const targets = pools.map(pool => pool.pool)

  const totalAssets = await options.api.multiCall({ abi: 'uint256:totalAssets', calls: targets })
  const decimals = await options.api.multiCall({ abi: 'uint8:decimals', calls: targets })
  const oneShareCalls = targets.map((target, i) => ({ target, params: [String(10 ** Number(decimals[i]))] }))
  const indexBefore = await options.fromApi.multiCall({ abi: 'function convertToAssets(uint256) view returns (uint256)', calls: oneShareCalls })
  const indexAfter = await options.toApi.multiCall({ abi: 'function convertToAssets(uint256) view returns (uint256)', calls: oneShareCalls })

  pools.forEach(({ token }, i) => {
    const interest = (Number(indexAfter[i]) - Number(indexBefore[i])) * Number(totalAssets[i]) / 10 ** Number(decimals[i])
    addBorrowInterest(balances, token, interest, INTEREST_FEE)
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
  Fees: 'Borrow interest paid by borrowers, plus the profit the Gearbox treasury takes when credit accounts repay or are liquidated, net of the bad-debt losses the treasury covers.',
  Revenue: 'Share of borrow interest and repayment profit that goes to the Gearbox treasury, net of the bad-debt losses it covers.',
  SupplySideRevenue: 'Borrow interest paid to passive lenders, minus bad-debt losses the treasury could not cover.',
  ProtocolRevenue: 'Share of borrow interest and repayment profit that goes to the Gearbox treasury, net of the bad-debt losses it covers.',
  HoldersRevenue: 'No revenue share to GEAR token holders.',
}

const breakdownMethodology = {
  Fees: {
    [METRIC.BORROW_INTEREST]: 'Interest paid by borrowers on all credit accounts, minus bad-debt losses passed to lenders when the treasury cannot cover them.',
    [REPAY_PROFIT]: 'Profit the Gearbox treasury takes when credit accounts repay or are liquidated, net of the bad-debt losses it covers.',
  },
  SupplySideRevenue: {
    [METRIC.BORROW_INTEREST]: 'Interest paid by credit accounts to passive lenders, minus bad-debt losses the treasury could not cover.',
  },
  Revenue: {
    [METRIC.BORROW_INTEREST]: 'Share of borrow interest collected by the Gearbox treasury.',
    [REPAY_PROFIT]: 'Profit the Gearbox treasury takes when credit accounts repay or are liquidated, net of the bad-debt losses it covers.',
  },
  ProtocolRevenue: {
    [METRIC.BORROW_INTEREST]: 'Share of borrow interest collected by the Gearbox treasury.',
    [REPAY_PROFIT]: 'Profit the Gearbox treasury takes when credit accounts repay or are liquidated, net of the bad-debt losses it covers.',
  },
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
