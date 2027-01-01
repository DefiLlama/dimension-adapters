import { ethers } from "ethers";
import { Adapter, FetchOptions } from "../adapters/types";
import AaveAbis from "../helpers/aave/abi";
import { decodeReserveConfig } from "../helpers/aave/helper";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";

type Pool = { address: string, from: string, to?: string }

// feeDistribution: Radiant MiddleFeeDistribution (proxy) on each chain. It sends `operationExpenseRatio` of the
// platform fees to the operationExpenses treasury (protocol revenue) and the rest to dLP lockers.
// pools: lending pools with the first full hour after their first reserves were listed. The first Arbitrum and BSC
// pools stopped answering in the exploit of 2024-10-16 17:10 UTC and were replaced by new ones.
const config: Record<string, { feeDistribution: string, pools: Pool[], start: string }> = {
  [CHAIN.ARBITRUM]: {
    feeDistribution: '0xE10997B8d5C6e8b660451f61accF4BBA00bc901f',
    pools: [
      { address: '0xF4B1486DD74D07706052A33d31d7c0AAFD0659E1', from: '2023-03-19T00:00Z', to: '2024-10-16T17:00Z' },
      { address: '0xE23B4AE3624fB6f7cDEF29bC8EAD912f1Ede6886', from: '2024-12-12T10:00Z' },
    ],
    start: '2023-03-18',
  },
  [CHAIN.BSC]: {
    feeDistribution: '0xcebdff400A23E5Ad1CDeB11AfdD0087d5E9dFed8',
    pools: [
      { address: '0xd50Cf00b6e600Dd036Ba8eF475677d816d6c4281', from: '2023-03-27T16:00Z', to: '2024-10-16T17:00Z' },
      { address: '0xCcf31D54C3A94f67b8cEFF8DD771DE5846dA032c', from: '2025-01-28T10:00Z' },
    ],
    start: '2023-03-26',
  },
  [CHAIN.ETHEREUM]: {
    feeDistribution: '0x28E395a54a64284DBA39652921Cd99924f4e3797',
    pools: [{ address: '0xA950974f64aA33f27F6C5e017eEE93BF7588ED07', from: '2023-10-31T01:00Z' }],
    start: '2023-11-01',
  },
  [CHAIN.BASE]: {
    feeDistribution: '0xC49b4D1e6CbbF4cAEf542f297449696d8B47E411',
    pools: [{ address: '0x30798cFe2CCa822321ceed7e6085e633aAbC492F', from: '2024-06-21T17:00Z' }],
    start: '2024-06-28',
  },
}

const abis = {
  getReserveData: 'function getReserveData(address) view returns (tuple(tuple(uint256 data) configuration, uint128 liquidityIndex, uint128 variableBorrowIndex, uint128 currentLiquidityRate, uint128 currentVariableBorrowRate, uint128 currentStableBorrowRate, uint40 lastUpdateTimestamp, address aTokenAddress, address stableDebtTokenAddress, address variableDebtTokenAddress, address interestRateStrategyAddress, uint8 id))',
  getAssetPrice: 'function getAssetPrice(address) view returns (uint256)',
  // Aave V2's event plus the address that receives the protocol's half of the liquidation bonus
  liquidationCall: 'event LiquidationCall(address indexed collateralAsset, address indexed debtAsset, address indexed user, uint256 debtToCover, uint256 liquidatedCollateralAmount, address liquidator, bool receiveAToken, address liquidationFeeTo)',
  mint: 'event Mint(address indexed from, uint256 value, uint256 index)',
  deposit: 'event Deposit(address indexed reserve, address user, address indexed onBehalfOf, uint256 amount, uint16 indexed referral)',
}

const PLATFORM_FEES = 'Borrow Interest Platform Fees'
const TO_TREASURY = 'Borrow Interest Platform Fees To Operation Expenses'
const TO_LOCKERS = 'Borrow Interest Platform Fees To dLP Lockers'
const INTEREST_TO_LENDERS = 'Borrow Interest To Lenders'
const LIQUIDATION_TO_LIQUIDATORS = 'Liquidation Fees To Liquidators'
const LIQUIDATION_TO_TREASURY = 'Liquidation Fees To Treasury'

// RATIO_DIVISOR on the MiddleFeeDistribution proxy, 10000 on every chain
const RATIO_DIVISOR = 10000

const toTopic = (address: string) => ethers.zeroPadValue(address.toLowerCase(), 32)

const RAY = 10n ** 27n
// Radiant's oracle returns USD prices with 8 decimals on every chain
const PRICE_DECIMALS = 8

// runs are hourly, so a pool counts only in hours that fall entirely within its life
const isOpen = ({ from, to }: Pool, { startTimestamp, endTimestamp }: FetchOptions) =>
  startTimestamp >= Date.parse(from) / 1000 && (!to || endTimestamp <= Date.parse(to) / 1000)

// Platform fees, lenders' interest and liquidation bonuses of one pool, in USD at Radiant's own oracle prices:
// DefiLlama has no 2023-2024 price for WETH and USDT on Arbitrum or ETH on BSC.
const getPoolUsd = async (pool: string, { fromApi, toApi, getLogs }: FetchOptions) => {
  const provider = await toApi.call({ target: pool, abi: 'address:getAddressesProvider' })
  const oracle = await toApi.call({ target: provider, abi: 'address:getPriceOracle' })
  const assets: string[] = await toApi.call({ target: pool, abi: AaveAbis.getReservesList })
  // read at the start of the hour: Radiant can set an asset's liquidation bonus to 0, as it did for USDC on 2024-01-04
  const reserves = await fromApi.multiCall({ target: pool, abi: abis.getReserveData, calls: assets })
  const prices = await toApi.multiCall({ target: oracle, abi: abis.getAssetPrice, calls: assets })
  const reserveConfigs = reserves.map(({ configuration }) => decodeReserveConfig(configuration.data))
  const toUsd = (amount: bigint, i: number) =>
    Number(amount) / 10 ** reserveConfigs[i].decimals * Number(prices[i]) / 10 ** PRICE_DECIMALS

  // the index also takes in flash loan premiums, which Radiant pays to lenders
  const indexesBefore = await fromApi.multiCall({ target: pool, abi: AaveAbis.getReserveNormalizedIncome, calls: assets })
  const indexesAfter = await toApi.multiCall({ target: pool, abi: AaveAbis.getReserveNormalizedIncome, calls: assets })
  // the index is 0 for a reserve not listed yet, and it only falls when a reserve is restarted, as native USDC
  // on Arbitrum was on 2024-01-19 after an attack had inflated its index: neither has interest or fees to count
  const listed = assets.map((_, i) => i).filter(i => BigInt(indexesBefore[i]) > 0n && BigInt(indexesAfter[i]) >= BigInt(indexesBefore[i]))
  const rTokens: string[] = listed.map(i => reserves[i].aTokenAddress)
  const scaledSupplies = await fromApi.multiCall({ abi: 'uint256:scaledTotalSupply', calls: rTokens })
  const lenderInterest = listed.reduce((sum, i, k) =>
    sum + toUsd(BigInt(scaledSupplies[k]) * (BigInt(indexesAfter[i]) - BigInt(indexesBefore[i])) / RAY, i), 0)

  // Radiant takes its fee by minting rTokens to the treasury each rToken names: feeDistribution, or a converter that
  // sells them and pays it. Rewards that Radiant adds to feeDistribution itself are transfers, so they are not counted.
  const treasuries = await toApi.multiCall({ abi: 'address:RESERVE_TREASURY_ADDRESS', calls: rTokens })
  const treasuryTopics = [...new Set(treasuries)].map(toTopic)
  const mints = await getLogs({ targets: rTokens, eventAbi: abis.mint, extraTopics: [treasuryTopics], flatten: false } as any)
  // the converter also makes deposits of its own, which mint rTokens too but are not fees
  const deposits = await getLogs({ target: pool, eventAbi: abis.deposit, extraTopics: [null, treasuryTopics] } as any)
  const sumOf = (amounts: any[]) => amounts.reduce((total: bigint, amount) => total + BigInt(amount), 0n)
  const platformFees = listed.reduce((sum, i, k) => {
    const minted = sumOf(mints[k].map(({ value }: any) => value))
    const deposited = sumOf(deposits.filter(({ reserve }) => reserve.toLowerCase() === assets[i].toLowerCase()).map(({ amount }) => amount))
    return sum + toUsd(minted - deposited, i)
  }, 0)

  const indexOf = (asset: string) => assets.findIndex(a => a.toLowerCase() === asset.toLowerCase())
  const liquidations = await getLogs({ target: pool, eventAbi: abis.liquidationCall })
  const liquidationBonus = liquidations.reduce((sum, { collateralAsset, debtAsset, debtToCover }) => {
    // liquidationBonus is in basis points and includes the debt itself: 10500 is a 5% bonus
    const bonus = BigInt(reserveConfigs[indexOf(collateralAsset)].liquidationBonus) - 10000n
    return sum + toUsd(BigInt(debtToCover) * bonus / 10000n, indexOf(debtAsset))
  }, 0)

  return { platformFees, lenderInterest, liquidationBonus }
}

const fetch = async (options: FetchOptions) => {
  const { feeDistribution, pools } = config[options.chain]
  const pool = pools.find(pool => isOpen(pool, options))
  const { platformFees, lenderInterest, liquidationBonus } = pool
    ? await getPoolUsd(pool.address, options)
    : { platformFees: 0, lenderInterest: 0, liquidationBonus: 0 }

  // governance-set (0-20% until May 2025, 40% since); changed 11 times across all chains, so read once per window
  // and only when there are fees: on Base the contract was not set up yet in the first hours of 2024-06-28
  const opexShare = platformFees ? Number(await options.api.call({ target: feeDistribution, abi: 'uint256:operationExpenseRatio' })) / RATIO_DIVISOR : 0
  const treasuryUsd = platformFees * opexShare
  const lockerUsd = platformFees - treasuryUsd

  const dailyFees = options.createBalances()
  const dailySupplySideRevenue = options.createBalances()
  const dailyRevenue = options.createBalances()
  const dailyProtocolRevenue = options.createBalances()
  const dailyHoldersRevenue = options.createBalances()

  dailyFees.addUSDValue(platformFees, PLATFORM_FEES)
  dailyRevenue.addUSDValue(treasuryUsd, TO_TREASURY)
  dailyRevenue.addUSDValue(lockerUsd, TO_LOCKERS)
  dailyProtocolRevenue.addUSDValue(treasuryUsd, TO_TREASURY)
  dailyHoldersRevenue.addUSDValue(lockerUsd, TO_LOCKERS)

  dailyFees.addUSDValue(lenderInterest, METRIC.BORROW_INTEREST)
  dailySupplySideRevenue.addUSDValue(lenderInterest, INTEREST_TO_LENDERS)

  // half of the bonus goes to liquidationFeeTo, Radiant's treasury:
  // https://github.com/radiant-capital/v2/blob/cd618877/contracts/lending/lendingpool/LendingPoolCollateralManager.sol#L318
  const halfBonus = liquidationBonus / 2
  dailyFees.addUSDValue(liquidationBonus, METRIC.LIQUIDATION_FEES)
  dailySupplySideRevenue.addUSDValue(halfBonus, LIQUIDATION_TO_LIQUIDATORS)
  dailyRevenue.addUSDValue(halfBonus, LIQUIDATION_TO_TREASURY)
  dailyProtocolRevenue.addUSDValue(halfBonus, LIQUIDATION_TO_TREASURY)

  return { dailyFees, dailySupplySideRevenue, dailyRevenue, dailyProtocolRevenue, dailyHoldersRevenue }
}

const methodology = {
  Fees: "All interest and flash loan fees paid by Radiant's borrowers, plus the bonus that liquidated borrowers pay on the debt repaid for them. Excludes Radiant's isolated markets.",
  Revenue: "Radiant's fee on borrow interest, split between the operationExpenses treasury and dLP lockers, plus the half of each liquidation bonus that goes to the treasury.",
  ProtocolRevenue: "Share of Radiant's fee on borrow interest sent to the operationExpenses treasury: 40% on every chain since May 2025, 0-20% before, set by Radiant governance. Also the treasury's half of each liquidation bonus.",
  HoldersRevenue: "Radiant's fee on borrow interest left after the operationExpenses share, forwarded to MultiFeeDistribution and distributed to dLP lockers: 60% since May 2025, 80-100% before. Rewards that Radiant paid to lockers from its own funds, such as its ARB grant, are not counted.",
  SupplySideRevenue: "Interest and flash loan fees earned by lenders, plus the half of each liquidation bonus kept by the liquidator.",
}

const breakdownMethodology = {
  Fees: {
    [PLATFORM_FEES]: "The fee Radiant charges on the interest its borrowers pay, counted when the lending pool mints it to Radiant's fee collector.",
    [METRIC.BORROW_INTEREST]: "The interest left for lenders after Radiant's fee, counted as it accrues, including the flash loan fees that Radiant passes on to lenders.",
    [METRIC.LIQUIDATION_FEES]: "The bonus that liquidated borrowers pay on top of the debt repaid for them, 5-15% on most assets.",
  },
  Revenue: {
    [TO_TREASURY]: "The part of Radiant's fee on borrow interest that pays operation expenses: 40% since May 2025, 0-20% before.",
    [TO_LOCKERS]: "The part of Radiant's fee on borrow interest that is paid to dLP lockers: 60% since May 2025, 80-100% before.",
    [LIQUIDATION_TO_TREASURY]: "The half of each liquidation bonus that is paid to Radiant's treasury.",
  },
  ProtocolRevenue: {
    [TO_TREASURY]: "Radiant's fee on borrow interest that goes to the operation expenses treasury: 40% since May 2025, 0-20% before.",
    [LIQUIDATION_TO_TREASURY]: "The half of each liquidation bonus that is paid to Radiant's treasury.",
  },
  HoldersRevenue: {
    [TO_LOCKERS]: "Radiant's fee on borrow interest that is distributed to dLP lockers: 60% since May 2025, 80-100% before.",
  },
  SupplySideRevenue: {
    [INTEREST_TO_LENDERS]: "The interest left for lenders after Radiant's fee, including the flash loan fees that Radiant passes on to lenders.",
    [LIQUIDATION_TO_LIQUIDATORS]: "The half of each liquidation bonus that is kept by the liquidator.",
  },
}

const adapter: Adapter = {
  fetch, methodology, breakdownMethodology,
  version: 2,
  pullHourly: true,
  adapter: config,
}

export default adapter;
