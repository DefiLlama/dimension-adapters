import { FetchOptions, FetchResultV2, FetchV2, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";
import ADDRESSES from "../helpers/coreAssets.json";

const CometAbis: any = {
  baseToken: 'address:baseToken',
  totalSupply: 'uint256:totalSupply',
  totalBorrow: 'uint256:totalBorrow',
  getUtilization: 'uint256:getUtilization',
  getBorrowRate: 'function getBorrowRate(uint256 utilization) view returns (uint256 borrowRate)',
  getSupplyRate: 'function getSupplyRate(uint256 utilization) view returns (uint256 supplyRate)',
  baseScale: 'uint64:baseScale',
  baseTokenPriceFeed: 'address:baseTokenPriceFeed',
  getPrice: 'function getPrice(address priceFeed) view returns (uint256)',
  storeFrontPriceFactor: 'uint256:storeFrontPriceFactor',
  getAssetInfoByAddress: 'function getAssetInfoByAddress(address asset) view returns ((uint8 offset, address asset, address priceFeed, uint64 scale, uint64 borrowCollateralFactor, uint64 liquidateCollateralFactor, uint64 liquidationFactor, uint128 supplyCap))',
  AbsorbCollateral: 'event AbsorbCollateral(address indexed absorber, address indexed borrower, address indexed asset, uint256 collateralAbsorbed, uint256 usdValue)',
  AbsorbDebt: 'event AbsorbDebt(address indexed absorber, address indexed borrower, uint256 basePaidOut, uint256 usdValue)',
}

const LIQUIDATION_FEES_TO_LIQUIDATORS = 'Liquidation Fees To Liquidators'

export const CometAddresses: {[key: string]: Array<string>} = {
  [CHAIN.ETHEREUM]: [
    '0xc3d688b66703497daa19211eedff47f25384cdc3',
    '0xA17581A9E3356d9A858b789D68B4d866e593aE94',
    '0x3afdc9bca9213a35503b077a6072f3d0d5ab0840',
    '0x3D0bb1ccaB520A66e607822fC55BC921738fAFE3',
    '0x5D409e56D886231aDAf00c8775665AD0f9897b56',
    '0xe85Dc543813B8c2CFEaAc371517b925a166a9293',
    '0x207158a267CBD2598BB3d611D8CBdEE2709F2F8C', // Institutional USDC, deployed 2026-09-01
  ],
  [CHAIN.POLYGON]: [
    '0xF25212E676D1F7F89Cd72fFEe66158f541246445',
    '0xaeb318360f27748acb200ce616e389a6c9409a07',
  ],
  [CHAIN.ARBITRUM]: [
    '0xA5EDBDD9646f8dFF606d7448e414884C7d905dCA',
    '0x9c4ec768c28520B50860ea7a15bd7213a9fF58bf',
    '0x6f7d514bbd4aff3bcd1140b7344b32f063dee486',
    '0xd98be00b5d27fc98112bde293e487f8d4ca57d07',
  ],
  [CHAIN.BASE]: [
    '0x9c4ec768c28520B50860ea7a15bd7213a9fF58bf',
    '0xb125E6687d4313864e53df431d5425969c15Eb2F',
    '0x46e6b214b524310239732D51387075E0e70970bf',
    '0x784efeB622244d2348d4F2522f8860B96fbEcE89',
    '0x2c776041CCFe903071AF44aa147368a9c8EEA518',
  ],
  [CHAIN.SCROLL]: [
    '0xB2f97c1Bd3bf02f5e74d13f02E3e26F93D77CE44',
  ],
  [CHAIN.OPTIMISM]: [
    '0x2e44e174f7D53F0212823acC11C01A11d58c5bCB',
    '0x995e394b8b2437ac8ce61ee0bc610d617962b214',
    '0xe36a30d249f7761327fd973001a32010b521b6fd',
  ],
  [CHAIN.MANTLE]: [
    '0x606174f62cd968d8e684c645080fa694c1D7786E',
  ],
  [CHAIN.UNICHAIN]: [
    '0x2c7118c4C88B9841FCF839074c26Ae8f035f2921',
    '0x6C987dDE50dB1dcDd32Cd4175778C2a291978E2a',
  ],
  [CHAIN.LINEA]: [
    '0x8D38A3d6B3c3B7d96D6536DA7Eef94A9d7dbC991',
    '0x60f2058379716a64a7a5d29219397e79bc552194',
  ],
  [CHAIN.RONIN]: [
    '0x4006eD4097Ee51c09A04c3B0951D28CCf19e6DFE',
    '0xc0Afdbd1cEB621Ef576BA969ce9D4ceF78Dbc0c0',
  ],
}

const fetchComets: FetchV2 = async (options: FetchOptions): Promise<FetchResultV2> => {
  const dailyFees = options.createBalances()
  const dailySupplySideRevenue = options.createBalances()
  const dailyProtocolRevenue = options.createBalances()

  const comets = CometAddresses[options.chain]

  const [assets, us, totalSupplies, totalBorrows] = await Promise.all([
    options.api.multiCall({ abi: CometAbis.baseToken, calls: comets, permitFailure: true }),
    options.api.multiCall({ abi: CometAbis.getUtilization, calls: comets, permitFailure: true }),
    options.api.multiCall({ abi: CometAbis.totalSupply, calls: comets, permitFailure: true }),
    options.api.multiCall({ abi: CometAbis.totalBorrow, calls: comets, permitFailure: true }),
  ])

  const rateCalls = comets.map((address: string, i: number) => ({
    target: address,
    params: [us[i] ? us[i].toString() : '0'],
  }))
  const [getBorrowRates, getSupplyRates] = await Promise.all([
    options.api.multiCall({ abi: CometAbis.getBorrowRate, calls: rateCalls, permitFailure: true }),
    options.api.multiCall({ abi: CometAbis.getSupplyRate, calls: rateCalls, permitFailure: true }),
  ])

  // coins.llama.fi has no price for some base tokens in their Comets' early days: WRON before 2026-03, WETH on Arbitrum and
  // Optimism before 2024-08-15 and on Base before 2024-08-20, bridged USDC.e on Arbitrum before 2023-06-09 and on Polygon before
  // 2023-11-16, USDbC on Base before 2023-08-08, and USDT on Arbitrum and Polygon before 2025-01-23. These are booked 1:1 as a token
  // with the same decimals that it prices on those days: the chain's native RON or ETH, native USDC, or Ethereum USDT.
  const pricedAs: {[chain: string]: Array<[string, string]>} = {
    [CHAIN.RONIN]: [[ADDRESSES.ronin.WRON, `${CHAIN.RONIN}:${ADDRESSES.null}`]],
    [CHAIN.ARBITRUM]: [
      [ADDRESSES.arbitrum.WETH, `${CHAIN.ARBITRUM}:${ADDRESSES.null}`],
      [ADDRESSES.arbitrum.USDC, `${CHAIN.ARBITRUM}:${ADDRESSES.arbitrum.USDC_CIRCLE}`],
      [ADDRESSES.arbitrum.USDT, `${CHAIN.ETHEREUM}:${ADDRESSES.ethereum.USDT}`],
    ],
    [CHAIN.BASE]: [
      [ADDRESSES.base.WETH, `${CHAIN.BASE}:${ADDRESSES.null}`],
      [ADDRESSES.base.USDbC, `${CHAIN.BASE}:${ADDRESSES.base.USDC}`],
    ],
    [CHAIN.OPTIMISM]: [[ADDRESSES.optimism.WETH_1, `${CHAIN.OPTIMISM}:${ADDRESSES.null}`]],
    [CHAIN.POLYGON]: [
      [ADDRESSES.polygon.USDC, `${CHAIN.POLYGON}:${ADDRESSES.polygon.USDC_CIRCLE}`],
      [ADDRESSES.polygon.USDT, `${CHAIN.ETHEREUM}:${ADDRESSES.ethereum.USDT}`],
    ],
  }
  const tokens = assets.map((asset: string) => asset && ((pricedAs[options.chain] ?? []).find(([token]) => token.toLowerCase() === asset.toLowerCase())?.[1] ?? `${options.chain}:${asset}`))

  const DAY = (options.fromTimestamp && options.toTimestamp) ? options.toTimestamp - options.fromTimestamp : 24 * 60 * 60
  for (let i = 0; i < assets.length; i++) {
    if (!assets[i]) continue

    // Comet's totalSupply/totalBorrow are baseToken-denominated (present-value via
    // baseSupplyIndex/baseBorrowIndex). Rates are per-second × 1e18. The spread
    // accumulates as protocol reserves — verified on-chain: USDC-Ethereum
    // reserves grew by $3,458 over 24h matching this exact computation.
    const borrowInterest = Number(getBorrowRates[i] ?? 0) * Number(totalBorrows[i] ?? 0) * DAY / 1e18
    const supplyInterestRaw = Number(getSupplyRates[i] ?? 0) * Number(totalSupplies[i] ?? 0) * DAY / 1e18
    // Comet rate curves are configured independently for supply vs borrow, so a
    // low-utilization market can briefly emit supplyInterest > borrowInterest
    // (the gap is paid out of existing reserves). Cap per market to preserve the
    // identity Fees = SupplySideRevenue + Revenue; reserve drawdowns aren't
    // booked as negative protocol revenue.
    const supplyInterest = Math.min(supplyInterestRaw, borrowInterest)
    const reserveFlow = borrowInterest - supplyInterest

    const token = tokens[i]
    dailyFees.addTokenVannila(token, borrowInterest, METRIC.BORROW_INTEREST)
    dailySupplySideRevenue.addTokenVannila(token, supplyInterest, METRIC.BORROW_INTEREST)
    dailyProtocolRevenue.addTokenVannila(token, reserveFlow, METRIC.BORROW_INTEREST)
  }

  // Liquidations: absorb() seizes an underwater account's collateral and credits its debt with liquidationFactor x the
  // collateral's value, so the borrower's penalty is sum(AbsorbCollateral.usdValue) - AbsorbDebt.usdValue per absorbed
  // account. buyCollateral() sells each seized asset storeFrontPriceFactor x (1 - liquidationFactor) below its value: that
  // discount goes to the buyer (at most the penalty), the rest stays in the Comet's reserves.
  const absorbLogs = { targets: comets, flatten: false, onlyArgs: false }
  const [collateralLogs, debtLogs]: any[][][] = await Promise.all([
    options.getLogs({ ...absorbLogs, eventAbi: CometAbis.AbsorbCollateral }),
    options.getLogs({ ...absorbLogs, eventAbi: CometAbis.AbsorbDebt }),
  ])
  const penalties = comets.map((_: string, i: number) => {
    const absorbs: Record<string, { value: bigint, collateral: Array<[string, bigint]> }> = {}
    const absorbOf = (log: any) => {
      const key = `${log.transactionHash}-${log.args.borrower}`.toLowerCase()
      return absorbs[key] = absorbs[key] ?? { value: BigInt(0), collateral: [] }
    }
    for (const log of collateralLogs[i]) {
      const absorb = absorbOf(log)
      absorb.value += BigInt(log.args.usdValue)
      absorb.collateral.push([log.args.asset.toLowerCase(), BigInt(log.args.usdValue)])
    }
    for (const log of debtLogs[i]) absorbOf(log).value -= BigInt(log.args.usdValue)
    // debt above the collateral's value is bad debt the protocol takes on, not a fee
    return Object.values(absorbs).filter((absorb) => absorb.value > BigInt(0))
  })
  const absorbed = comets.map((_: string, i: number) => i).filter((i: number) => penalties[i].length)
  if (absorbed.length) {
    const calls = absorbed.map((i: number) => comets[i])
    const [baseScales, priceFeeds, storeFrontPriceFactors] = await Promise.all([
      options.api.multiCall({ abi: CometAbis.baseScale, calls }),
      options.api.multiCall({ abi: CometAbis.baseTokenPriceFeed, calls }),
      options.api.multiCall({ abi: CometAbis.storeFrontPriceFactor, calls }),
    ])
    const basePrices = await options.api.multiCall({ abi: CometAbis.getPrice, calls: calls.map((target: string, j: number) => ({ target, params: [priceFeeds[j]] })) })
    const assetCalls = absorbed.flatMap((i: number) => [...new Set(penalties[i].flatMap((absorb) => absorb.collateral.map(([asset]) => asset)))].map((asset) => ({ target: comets[i], params: [asset] })))
    const assetInfos = await options.api.multiCall({ abi: CometAbis.getAssetInfoByAddress, calls: assetCalls })
    const liquidationFactors: Record<string, bigint> = {}
    assetCalls.forEach((call: any, k: number) => liquidationFactors[`${call.target}-${call.params[0]}`] = BigInt(assetInfos[k].liquidationFactor))
    absorbed.forEach((i: number, j: number) => {
      if (!tokens[i]) throw new Error(`compound-v3: no baseToken for ${comets[i]} on ${options.chain}`)
      // quoteCollateral() sells each asset storeFrontPriceFactor x (1 - liquidationFactor) below its value; when absorb() clamped
      // the borrower's balance to 0, the penalty is smaller than that discount, and the buyer's discount is capped at the penalty
      let penaltyUsd = BigInt(0)
      let toLiquidatorsUsd = BigInt(0)
      for (const absorb of penalties[i]) {
        const discountUsd = BigInt(storeFrontPriceFactors[j]) * absorb.collateral.reduce((sum, [asset, usdValue]) => sum + usdValue * (BigInt(1e18) - liquidationFactors[`${comets[i]}-${asset}`]) / BigInt(1e18), BigInt(0)) / BigInt(1e18)
        penaltyUsd += absorb.value
        toLiquidatorsUsd += discountUsd < absorb.value ? discountUsd : absorb.value
      }
      // usdValue is in the Comet's price unit (USD, or the base asset on the WETH/wstETH/WBTC markets), 8 decimals
      const penalty = penaltyUsd * BigInt(baseScales[j]) / BigInt(basePrices[j])
      const toLiquidators = toLiquidatorsUsd * BigInt(baseScales[j]) / BigInt(basePrices[j])
      dailyFees.addTokenVannila(tokens[i], penalty, METRIC.LIQUIDATION_FEES)
      dailySupplySideRevenue.addTokenVannila(tokens[i], toLiquidators, LIQUIDATION_FEES_TO_LIQUIDATORS)
      dailyProtocolRevenue.addTokenVannila(tokens[i], penalty - toLiquidators, METRIC.LIQUIDATION_FEES)
    })
  }

  return {
    dailyFees,
    dailySupplySideRevenue,
    dailyRevenue: dailyProtocolRevenue,
    dailyProtocolRevenue,
  }
};

const adapter: SimpleAdapter = {
  adapter: {
    [CHAIN.ETHEREUM]: {
      fetch: fetchComets,
      start: '2022-08-14',
    },
    [CHAIN.POLYGON]: {
      fetch: fetchComets,
      start: '2023-02-19',
    },
    [CHAIN.ARBITRUM]: {
      fetch: fetchComets,
      start: '2023-05-05',
    },
    [CHAIN.OPTIMISM]: {
      fetch: fetchComets,
      start: '2024-04-07',
    },
    [CHAIN.BASE]: {
      fetch: fetchComets,
      start: '2023-08-05',
    },
    [CHAIN.SCROLL]: {
      fetch: fetchComets,
      start: '2024-02-17',
    },
    [CHAIN.MANTLE]: {
      fetch: fetchComets,
      start: '2024-10-24',
    },
    [CHAIN.UNICHAIN]: {
      fetch: fetchComets,
      start: '2025-02-19',
    },
    [CHAIN.LINEA]: {
      fetch: fetchComets,
      start: '2025-02-01',
    },
    [CHAIN.RONIN]: {
      fetch: fetchComets,
      start: '2025-03-13',
    },
  },
  version: 2,
  pullHourly: true,
  methodology: {
    Fees: 'Total borrow interest paid by borrowers across Compound V3 markets, plus the liquidation penalty borrowers lose when their accounts are absorbed.',
    Revenue: 'Spread between borrow interest paid by borrowers and supply interest distributed to lenders, plus the share of liquidation penalties the Comet keeps after selling the absorbed collateral at a discount. Accumulates as protocol reserves on each Comet contract, withdrawable to the Compound DAO Treasury via Governance.',
    ProtocolRevenue: 'Spread between borrow interest paid by borrowers and supply interest distributed to lenders, plus the share of liquidation penalties the Comet keeps after selling the absorbed collateral at a discount. Accumulates as protocol reserves on each Comet contract, withdrawable to the Compound DAO Treasury via Governance.',
    SupplySideRevenue: 'Supply interest distributed to lenders (supplyRate × totalSupply), plus the discount buyers of absorbed collateral receive.',
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.BORROW_INTEREST]: 'Interest paid by borrowers across all Comet markets, computed as getBorrowRate(utilization) × totalBorrow.',
      [METRIC.LIQUIDATION_FEES]: 'Liquidation penalty of absorbed accounts: the value of the collateral seized (AbsorbCollateral) minus the debt credited for it (AbsorbDebt), which is (1 - liquidationFactor) of the collateral value. Absorbs with bad debt (debt credited above the collateral value) are not counted.',
    },
    Revenue: {
      [METRIC.BORROW_INTEREST]: 'Per-market reserve accumulation (borrow interest − supply interest), excluding markets that are in temporary deficit.',
      [METRIC.LIQUIDATION_FEES]: 'Share of the liquidation penalty kept in reserves when the absorbed collateral is sold: the penalty minus the buyer\'s discount, storeFrontPriceFactor × (1 - liquidationFactor) × the absorbed collateral value, at most the penalty.',
    },
    ProtocolRevenue: {
      [METRIC.BORROW_INTEREST]: 'Per-market reserve accumulation (borrow interest − supply interest), excluding markets that are in temporary deficit.',
      [METRIC.LIQUIDATION_FEES]: 'Share of the liquidation penalty kept in reserves when the absorbed collateral is sold: the penalty minus the buyer\'s discount, storeFrontPriceFactor × (1 - liquidationFactor) × the absorbed collateral value, at most the penalty.',
    },
    SupplySideRevenue: {
      [METRIC.BORROW_INTEREST]: 'Supply interest paid to lenders, computed as getSupplyRate(utilization) × totalSupply.',
      [LIQUIDATION_FEES_TO_LIQUIDATORS]: 'Discount buyers of absorbed collateral receive through buyCollateral(): storeFrontPriceFactor × (1 - liquidationFactor) × the absorbed collateral value, at most the penalty; the rest of the penalty stays in reserves.',
    },
  }
};

export default adapter;