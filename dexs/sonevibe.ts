import { Balances } from '@defillama/sdk'
import { FetchOptions, SimpleAdapter } from '../adapters/types'
import { CHAIN } from '../helpers/chains'
import { getUniV2LogAdapter, getUniV3LogAdapter, UniGetRevenueRatioProps } from '../helpers/uniswap'

const feeConfig = {
  fees: 0.0025,
  userFeesRatio: 1,
  revenueRatio: 1 / 6,
  protocolRevenueRatio: 1 / 6,
  allowReadPairs: true,
}

// firstPairBlock: getUniV2LogAdapter throws on a factory with no pairs, so windows ending before it skip that factory.
// startBlock / startTimestamp: skip a factory before it existed (block lookup can land a few minutes early).
// Factories with startBlock and no firstPairBlock also skip when allPairsLength is 0 at toBlock.
// retiredAt: unix time the factory was retired. Windows starting at or after it skip the factory; stored history is left untouched.
type Factory = { factory: string, firstPairBlock?: number, startBlock?: number, startTimestamp?: number, retiredAt?: number }

// SoneVibe V3: unmodified Uniswap V3 factories (https://github.com/SoneVibe/Lending/tree/main/docs/deployments, pool init code hash
// 0xe34f199b19b2b4f47f68442619d555527d244f78a3297ea89325f843f87b8b54). The pool list comes from the factory PoolCreated cache, the
// same one the DefiLlama-Adapters TVL adapter (projects/sonevibe) fills, so that adapter must be live first.
// hasPools: false while the factory has created no pool yet; getUniV3LogAdapter throws on a factory without pools, so those windows are
// skipped. Flip it to true when the first pool exists.
type V3Factory = { factory: string, startBlock: number, startTimestamp: number, hasPools: boolean }

// start is the deployment UTC date of the chain's first factory.
const chainConfig: Record<string, { start: string, factories: Factory[], v3?: V3Factory }> = {
  [CHAIN.SONEIUM]: {
    start: '2025-12-15',
    factories: [
      // deploy 2025-12-15 01:47 UTC, tx 0x9f581dd19987a5734aae19d1f6c5cfa4b9e379ef970cf5ea2b914701e16b8a58
      { factory: '0x06C0b58287794a0bdce20ce768b601CA974618DC' },
      // Replacement factory whose pairs have no admin withdrawal. Verified VibePair (solc 0.8.30, e.g. pair
      // 0x9726eceb595376765f7391e16e438cfb7b8d71f2) keeps the 25/10000 swap check, the (rootK * 5) + rootKLast
      // _mintFee denominator and the same feeTo. Both factories' pairs are summed.
      // Deploy 2026-11-10 03:56:01 UTC, block 30574105, tx 0x69f8165d69abe21ac04f9e9b2e05e67fe97a2fd7ee976d97732068c0a2e57ad4.
      // allPairsLength is 0 at block 30575038 and 1 at 30575039.
      { factory: '0x77b141dCFDa726e239efF005E3DE7A47AeBFf948', firstPairBlock: 30575039 },
    ],
    // V3 factory deployed 2026-12-11 16:28:23 UTC, block 31935876, tx 0x8577d0c746511f88b39dc440568adcf8e502c1329d154686a5f01d26511b1255. No pool yet.
    v3: { factory: '0x4F93440A790c7356715A99Bfe6482e4c22CDf1bc', startBlock: 31935876, startTimestamp: 1797006503, hasPools: false },
  },
  [CHAIN.ASTAR]: {
    start: '2025-12-17',
    // deploy 2025-12-17 00:53 UTC, tx 0x4b827d33029655df52a66acabb6c404cdf334cfb0086c9f8a2c91110647930d5; first pair after feeTo
    // V2 factory retired 2026-11-23 (retiredAt below): windows from that date skip it, stored history is left untouched and stays refillable.
    factories: [{ factory: '0x1b404A1e41cCe5f98DC9CBF0c1372F8b68e2588c', retiredAt: 1795392000 }],
    // V3 factory deployed 2026-12-11 16:41:54 UTC, block 15857659, tx 0x478c4d31910818dacc0dd09df64b41e7a4cc863ff8c28a22b058f93f770e4495. No pool yet.
    v3: { factory: '0xB9bFE0b79c1F4f3D2aca857b47270292Bd827e8E', startBlock: 15857659, startTimestamp: 1797007314, hasPools: false },
  },
  [CHAIN.BSC]: {
    start: '2026-02-18',
    factories: [
      // deploy 2026-02-18 03:53 UTC, block 81868992; first pair 04:47 UTC after feeTo
      { factory: '0xaf905e66038EcE89e03D843B35a11D262053B630' },
      // New factory, same bytecode as current Soneium/Arbitrum. Deploy 2026-11-22 04:31:58 UTC,
      // block 135015600, tx 0x6932510372c01bbb24097137f34411ee1b7c4d45a2c308e2e83b5d72ce3823fd.
      // Keep the original factory above for history. Pair creation is closed and allPairsLength
      // is still 0; skip until a pair exists (getUniV2LogAdapter throws on a factory with no pairs).
      { factory: '0x26b13e7e923e964b0514B3167A90901B49DAe205', startBlock: 135015600, startTimestamp: 1795321918 },
    ],
    // V3 factory deployed 2026-12-03 03:44:25 UTC, block 137120115. Pool 0x4d6D27e419181d384BB56D884E917eda1E5aCD6E (USDT/WBNB 0.05%) and more.
    v3: { factory: '0xE8F28c9702526A309EF7B74c3B9d7579861b5fe0', startBlock: 137120115, startTimestamp: 1796269465, hasPools: true },
  },
  [CHAIN.ARBITRUM]: {
    start: '2026-11-05',
    // deploy 2026-11-05 05:04 UTC, block 521383212; feeTo set 05:11 UTC, first pair 05:41 UTC
    factories: [{ factory: '0xA95107ebE4e54480bA755061eF3207c3421150f0' }],
  },
  [CHAIN.BASE]: {
    // V3 only. Factory deployed 2026-12-09 17:39:12 UTC, block 68237882, tx 0x2f79dde6e45dcec3781709b9b7ab6886d669298819a898cfc6342e8e63e62e8b.
    start: '2026-12-09',
    factories: [],
    v3: { factory: '0xCe4a761e8673928E40F9C573777590b7d7e2212D', startBlock: 68237882, startTimestamp: 1796837952, hasPools: true },
  },
}

// V3 protocol share: slot0().feeProtocol per pool (1/N of each token's swap fee, collectable by the factory owner; 0 until the owner sets it).
// A pool whose slot0 cannot be read fails the run instead of being booked as 0.
const slot0AverageRevenueRatio = ({ protocolFeeRatioToken0, protocolFeeRatioToken1 }: UniGetRevenueRatioProps) => {
  if (protocolFeeRatioToken0 === undefined || protocolFeeRatioToken1 === undefined) throw new Error('sonevibe: slot0().feeProtocol unreadable')
  const rate = (protocolFeeRatioToken0 + protocolFeeRatioToken1) / 2
  return { _revenueRatio: rate, _protocolRevenueRatio: rate }
}


// Metrics getUniV2LogAdapter returns for feeConfig
const METRICS = ['dailyVolume', 'dailyFees', 'dailyUserFees', 'dailyRevenue', 'dailyProtocolRevenue', 'dailySupplySideRevenue']

const fetch = async (options: FetchOptions) => {
  const result: Record<string, Balances> = {}
  for (const metric of METRICS) result[metric] = options.createBalances()

  const { factories, v3 } = chainConfig[options.chain]
  for (const { factory, firstPairBlock, startBlock, startTimestamp, retiredAt } of factories) {
    if (retiredAt && options.startTimestamp >= retiredAt) continue
    // B2: gate on timestamp and the resolved end block (block lookup can land up to 5 minutes early).
    if (startTimestamp && options.endTimestamp < startTimestamp) continue
    if (startBlock && (await options.getToBlock()) < startBlock) continue
    if (firstPairBlock && (await options.getToBlock()) < firstPairBlock) continue
    // allPairsLength == 0: deployed but no pairs yet. getUniV2LogAdapter would throw on undefined pairs.
    if (startBlock && !firstPairBlock) {
      const pairsLength = await options.api.call({ target: factory, abi: 'uint256:allPairsLength' })
      if (!Number(pairsLength)) continue
    }
    const res = await getUniV2LogAdapter({ factory, ...feeConfig })(options)
    // B1: the helper returns 0 instead of balances when no pair passes its liquidity filter
    for (const metric of METRICS) if (typeof res[metric] === 'object') result[metric].add(res[metric])
  }

  // V3 pools (Uniswap V3 fork). Fee tier read from each PoolCreated log; users pay the whole tier fee.
  if (v3 && v3.hasPools && options.endTimestamp >= v3.startTimestamp && (await options.getToBlock()) >= v3.startBlock) {
    const res = await getUniV3LogAdapter({ factory: v3.factory, userFeesRatio: 1, dynamicProtocolFees: true, getRevenueRatio: slot0AverageRevenueRatio })(options)
    for (const metric of METRICS) if (typeof res[metric] === 'object') result[metric].add(res[metric])
  }

  return result
}

const methodology = {
  Volume: 'Volume is calculated from Swap events on VibeSwap (V2) pairs created by the VibeSwap factories and on SoneVibe V3 (Uniswap V3 fork) pools created by the SoneVibe V3 factories.',
  Fees: 'Each V2 swap pays a 0.25% fee. Each V3 swap pays the fee tier of its pool (0.05%, 0.3% or 1%).',
  UserFees: 'Users pay the whole swap fee: 0.25% on V2 pairs, the pool fee tier on V3 pools.',
  Revenue: 'V2: 1/6 of swap fees (~0.0417%) accrue to the protocol via the factory feeTo LP mint. V3: the per-pool slot0 feeProtocol share set by the factory owner (0 until set).',
  ProtocolRevenue: 'V2: 1/6 of swap fees (~0.0417%) go to the protocol feeTo address. V3: the per-pool slot0 feeProtocol share (0 until set).',
  SupplySideRevenue: 'V2: 5/6 of swap fees (~0.2083%) go to liquidity providers. V3: the swap fee minus the protocol share goes to liquidity providers.',
}

const breakdownMethodology = {
  Fees: { 'Token Swap Fees': methodology.Fees },
  UserFees: { 'Trading fees': methodology.UserFees },
  Revenue: { 'Protocol fees': methodology.Revenue },
  ProtocolRevenue: { 'Protocol fees': methodology.ProtocolRevenue },
  SupplySideRevenue: { 'LP fees': methodology.SupplySideRevenue },
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  methodology,
  breakdownMethodology,
}

export default adapter
