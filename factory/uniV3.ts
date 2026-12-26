import { CHAIN } from "../helpers/chains";
import { getPoolsFromSwapLogs, getUniV3LogAdapter, UniGetRevenueRatioProps, uniV3Exports } from "../helpers/uniswap";
import { createFactoryExports } from "./registry";
import { FetchOptions } from "../adapters/types";
import { getLogsSplitAtCap } from "../helpers/logs";
import { ChainApi } from "@defillama/sdk";
import { ethers } from "ethers";
import { IJSON } from "../adapters/types";

const algebraV3SwapEvent = 'event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 price, uint128 liquidity, int24 tick, uint24 overrideFee, uint24 pluginFee)'
const algebraV3PoolCreatedEvent = 'event Pool (address indexed token0, address indexed token1, address pool)'
const protocolFeesSwapEvent = 'event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint128 protocolFeesToken0, uint128 protocolFeesToken1)'
const algebraV2SwapEvent = 'event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 price, uint128 liquidity, int24 tick)'

// customLogic hooks: report volume only (fee split not documented or needs its own review)
const volumeOnly = ({ dailyVolume }: any) => ({ dailyVolume })

// stock uniV3 slot0.feeProtocol read per pool, all of the protocol share to the treasury
const slot0AverageRevenueRatio = ({ protocolFeeRatioToken0, protocolFeeRatioToken1 }: UniGetRevenueRatioProps) => {
  // a failed slot0 read leaves the ratio undefined; throw rather than report it as a 0% protocol share
  if (protocolFeeRatioToken0 === undefined || protocolFeeRatioToken1 === undefined) throw new Error('slot0().feeProtocol unreadable')
  const rate = (protocolFeeRatioToken0 + protocolFeeRatioToken1) / 2
  return { _revenueRatio: rate, _protocolRevenueRatio: rate }
}

// BlotSwap V3: per-pool slot0().feeProtocol (1/N of the swap fee per token, collectable by the factory owner); 0 on every pool
// checked on 2026-12-26, so LPs earn all fees; a pool whose feeProtocol cannot be read fails the run
const blotSwapRevenueRatio = ({ protocolFeeRatioToken0, protocolFeeRatioToken1 }: UniGetRevenueRatioProps) => {
  if (protocolFeeRatioToken0 === undefined || protocolFeeRatioToken1 === undefined) throw new Error('blotswap-v3: slot0().feeProtocol unreadable')
  const rate = (protocolFeeRatioToken0 + protocolFeeRatioToken1) / 2
  return { _revenueRatio: rate, _protocolRevenueRatio: rate }
}

// Kalos DEX: per-pool slot0().feeProtocol (1/N of the swap fee per token), switched to 5 (20% of the swap fee) on its
// first pools on 2026-11-09 13:53 UTC (block 3,259,435); a pool whose feeProtocol cannot be read fails the run
const kalosDexRevenueRatio = ({ protocolFeeRatioToken0, protocolFeeRatioToken1 }: UniGetRevenueRatioProps) => {
  if (protocolFeeRatioToken0 === undefined || protocolFeeRatioToken1 === undefined) throw new Error('kalos-dex: slot0().feeProtocol unreadable')
  const rate = (protocolFeeRatioToken0 + protocolFeeRatioToken1) / 2
  return { _revenueRatio: rate, _protocolRevenueRatio: rate }
}

// StockiumSwap: per-pool slot0().feeProtocol (1/N of the swap fee per token, collected by the factory owner); a pool whose
// feeProtocol cannot be read fails the run instead of being booked as 0
const stockiumSwapRevenueRatio = ({ protocolFeeRatioToken0, protocolFeeRatioToken1 }: UniGetRevenueRatioProps) => {
  if (protocolFeeRatioToken0 === undefined || protocolFeeRatioToken1 === undefined) throw new Error('stockiumswap: slot0().feeProtocol unreadable')
  const rate = (protocolFeeRatioToken0 + protocolFeeRatioToken1) / 2
  return { _revenueRatio: rate, _protocolRevenueRatio: rate }
}

// Enosys: per-pool slot0().feeProtocol (1/N of the swap fee per token, collectable by the factory owner); pools were switched
// on at 10 (10%) one by one from 2025-04-28, then to 5 (20%) in one tx on 2026-01-30 17:09 UTC (Flare block 54,677,365);
// a pool whose feeProtocol cannot be read fails the run
const enosysRevenueRatio = ({ protocolFeeRatioToken0, protocolFeeRatioToken1 }: UniGetRevenueRatioProps) => {
  if (protocolFeeRatioToken0 === undefined || protocolFeeRatioToken1 === undefined) throw new Error('enosys: slot0().feeProtocol unreadable')
  const rate = (protocolFeeRatioToken0 + protocolFeeRatioToken1) / 2
  return { _revenueRatio: rate, _protocolRevenueRatio: rate }
}

// Fluxion: per-pool slot0().feeProtocol (1/N of the swap fee per token, collectable by the factory owner). Pools are set to 4
// (25% of the swap fee) one by one, e.g. USDT0/WETH on 2026-02-27 13:03 UTC (Mantle block 92,033,550) while some pools read 4 in
// Dec 2025; a pool whose feeProtocol cannot be read fails the run
const fluxionRevenueRatio = ({ protocolFeeRatioToken0, protocolFeeRatioToken1 }: UniGetRevenueRatioProps) => {
  if (protocolFeeRatioToken0 === undefined || protocolFeeRatioToken1 === undefined) throw new Error('fluxion-network: slot0().feeProtocol unreadable')
  const rate = (protocolFeeRatioToken0 + protocolFeeRatioToken1) / 2
  return { _revenueRatio: rate, _protocolRevenueRatio: rate }
}

// Agni: the protocol share of each swap's fee, measured from the Swap log's protocolFeesToken0/1
const agniRevenueRatio = ({ protocolFeeRatio }: UniGetRevenueRatioProps) => {
  if (protocolFeeRatio === undefined) throw new Error('agni-fi: protocol fee ratio missing')
  return { _revenueRatio: protocolFeeRatio, _protocolRevenueRatio: protocolFeeRatio }
}

// Fluxion: wallets whose swaps are wash and incentive-farming volume, see the fluxion-network config below
const fluxionWashTraders = [
  '0x0f2b2d4f9ff742f7848a7294c48c0a205ee8b520', '0x51b4bcd5d56ad50e65d596e76dc198ef154cbe24', '0x557f7b7261fdd292d860fe17b8621c88a39c74e9',
  '0x982826ef9fd08ece818ea3b4136a57e5868a54ac', '0xadb74ac098e134629faf252dcacabc787286270e', '0xb64b42883df5fdc857db53413375a774089fb409',
  '0xbb94992da15920ae8d7a028e142308617b490485', '0xca100f5b7425eb3f2448b57c4b6aaa9a3185ab34', '0xde588a6f38c92d0b2dcea7ea4daa720415a7321a',
  '0xe733f8a1b67401dd7c0ca4e95f81b9a0e765c88f', '0xf4fa88b20e2adc5e25fe57865f229424f27216fc',
]

// https://docs.roninchain.com/apps/katana/swap-tokens
const katanaV3RevenueRatio = ({ poolFeeTier }: UniGetRevenueRatioProps) => {
  if (poolFeeTier === 0.0001) return { _revenueRatio: 0.5, _protocolRevenueRatio: 0.5 } // 20% of fees
  if (poolFeeTier === 0.003) return { _revenueRatio: 0.0005 / 0.003, _protocolRevenueRatio: 0.0005 / 0.003 } // ~ 16.6% of fees
  if (poolFeeTier === 0.01) return { _revenueRatio: 0.15, _protocolRevenueRatio: 0.15 } // 15% of fee
  return { _revenueRatio: 0, _protocolRevenueRatio: 0 }
}

// https://docs.zkswap.finance/highlights/fee
const zkswapV3RevenueRatio = ({ poolFeeTier }: UniGetRevenueRatioProps) => {
  if (poolFeeTier === 0.0001) return { _revenueRatio: 0.33, _protocolRevenueRatio: 0.33 }
  if (poolFeeTier === 0.0004) return { _revenueRatio: 0.34, _protocolRevenueRatio: 0.34 }
  if (poolFeeTier === 0.002) return { _revenueRatio: 0.32, _protocolRevenueRatio: 0.32 }
  if (poolFeeTier === 0.01) return { _revenueRatio: 0.32, _protocolRevenueRatio: 0.32 }
  return { _revenueRatio: 0, _protocolRevenueRatio: 0 }
}

// https://docs.dackieswap.xyz/dackieswap/product-features/traders/trading-fee#dackieswap-native-lp-fee
const dackieRevenueRatio = ({ poolFeeTier }: UniGetRevenueRatioProps) => {
  if (poolFeeTier === 0.0001) return { _revenueRatio: 0.33, _protocolRevenueRatio: 0.33 }
  if (poolFeeTier === 0.0005) return { _revenueRatio: 0.33, _protocolRevenueRatio: 0.33 }
  if (poolFeeTier === 0.0025) return { _revenueRatio: 0.32, _protocolRevenueRatio: 0.32 }
  if (poolFeeTier === 0.01) return { _revenueRatio: 0.33, _protocolRevenueRatio: 0.33 }
  return { _revenueRatio: 0, _protocolRevenueRatio: 0 }
}

// 9mm: each pool sets its protocol share in initialize() from its fee tier (verified on chain: a 0.25%
// pulsechain pool reads feeProtocol 209718400 and takes exactly 0.32 of the fee); half of the protocol's
// cut is passed on to token holders. https://9mm-pro.gitbook.io/9mm-pro/overview/revenue-sharing-model
const nineMmRevenueRatio = ({ poolFeeTier }: UniGetRevenueRatioProps) => {
  let _revenueRatio = 0.32
  if (poolFeeTier === 0.0001) _revenueRatio = 0.33
  if (poolFeeTier === 0.0005) _revenueRatio = 0.34
  const _holdersRevenueRatio = _revenueRatio * 0.5
  return { _revenueRatio, _protocolRevenueRatio: _revenueRatio - _holdersRevenueRatio, _holdersRevenueRatio }
}

// Keller CL: protocol revenue is what the pools emit in CollectProtocol
const kellerClCustomLogic = async ({ pairObject, dailyFees, fetchOptions, filteredPairs }: any) => {
  const collectProtocolEvent = 'event CollectProtocol(address indexed sender,address indexed recipient,uint128 amount0,uint128 amount1)'
  const { createBalances, getLogs } = fetchOptions
  const dailyRevenue = createBalances()

  await Promise.all(Object.keys(filteredPairs).map(async (pair) => {
    const [token0, token1] = pairObject[pair]
    const logs = await getLogs({ target: pair, eventAbi: collectProtocolEvent })
    logs.forEach((log: any) => {
      dailyRevenue.add(token0, log.amount0)
      dailyRevenue.add(token1, log.amount1)
    })
  }))

  return { dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue }
}

// Theorem (Algebra Integral 1.2.0): the pool plugin overrides the swap fee on every swap and the Swap log does not carry it,
// so neither fee() nor globalState().fee is what traders paid (measured 0% to 0.25% per pool against a stored 0.05%).
// Fees are measured instead from the community fee the pool sets aside on each swap (globalState().communityFee / 1000 of
// the swap fee): what accrued in the window = change in getCommunityFeePending() + transfers from the pool to its community vault.
// The vault's algebraFee (1000 = 100% on 2026-11-25) is the part of the community fee paid to Algebra, the rest is Theorem's.
const theoremCustomLogic = async ({ pairObject, dailyVolume, filteredPairs, fetchOptions }: any) => {
  const { createBalances, getLogs, chain, toApi, getFromBlock } = fetchOptions
  const pendingAbi = 'function getCommunityFeePending() view returns (uint128 pending0, uint128 pending1)'
  const stateAbi = 'function globalState() view returns (uint160 price, int24 tick, uint16 fee, uint8 pluginConfig, uint16 communityFee, bool unlocked)'
  const transferEvent = 'event Transfer(address indexed from, address indexed to, uint256 value)'
  const transferTopic = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'

  const dailyFees = createBalances()
  const dailyRevenue = createBalances()
  const dailySupplySideRevenue = createBalances()

  const pools = Object.keys(filteredPairs)
  if (!pools.length) return { dailyVolume, dailyFees, dailyUserFees: dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue, dailySupplySideRevenue }

  const startApi = new ChainApi({ chain, block: (await getFromBlock()) - 1 })
  const pendingStart = await startApi.multiCall({ abi: pendingAbi, calls: pools, permitFailure: true })
  const pendingEnd = await toApi.multiCall({ abi: pendingAbi, calls: pools, permitFailure: true })
  const states = await toApi.multiCall({ abi: stateAbi, calls: pools, permitFailure: true })
  const vaults = await toApi.multiCall({ abi: 'address:communityVault', calls: pools, permitFailure: true })
  const uniqueVaults = [...new Set(vaults.filter((v: any) => !!v).map((v: string) => v.toLowerCase()))] as string[]
  const algebraFees = await toApi.multiCall({ abi: 'uint16:algebraFee', calls: uniqueVaults, permitFailure: true })
  const algebraShare: IJSON<number> = {}
  uniqueVaults.forEach((vault, i) => { if (algebraFees[i] != null) algebraShare[vault] = Number(algebraFees[i]) / 1e3 })

  // community fee paid out during the window: token transfers from a pool to its community vault
  const paidOut: IJSON<bigint> = {}
  const tokens = [...new Set(pools.flatMap((pool) => pairObject[pool].map((t: string) => t.toLowerCase())))] as string[]
  for (const vault of uniqueVaults) {
    const vaultTopic = ethers.zeroPadValue(vault, 32)
    for (const token of tokens) {
      const logs = await getLogs({ target: token, eventAbi: transferEvent, topics: [transferTopic, null as any, vaultTopic] })
      logs.forEach((log: any) => {
        const key = `${String(log.from).toLowerCase()}-${token}-${vault}`
        paidOut[key] = (paidOut[key] ?? 0n) + BigInt(log.value)
      })
    }
  }

  pools.forEach((pool, i) => {
    // a pool that cannot be read at either end of the window is skipped (this includes a pool created inside the window)
    if (pendingStart[i] == null || pendingEnd[i] == null || states[i] == null || !vaults[i]) return
    const vault = vaults[i].toLowerCase()
    if (algebraShare[vault] === undefined) return
    const communityFeeRatio = Number(states[i].communityFee) / 1e3
    if (!communityFeeRatio) throw new Error(`theorem: community fee is 0 on ${pool}, swap fees cannot be measured from it`)
    pairObject[pool].forEach((token: string, side: number) => {
      const paid = paidOut[`${pool.toLowerCase()}-${token.toLowerCase()}-${vault}`] ?? 0n
      const accrued = BigInt(pendingEnd[i][side]) - BigInt(pendingStart[i][side]) + paid
      if (accrued < 0n) throw new Error(`theorem: negative community fee accrual on ${pool}`)
      const community = Number(accrued)
      const fee = community / communityFeeRatio
      const algebra = community * algebraShare[vault]
      dailyFees.add(token, fee, 'Token Swap Fees')
      dailyRevenue.add(token, community - algebra, 'Protocol fees')
      dailySupplySideRevenue.add(token, fee - community, 'LP fees')
      dailySupplySideRevenue.add(token, algebra, 'Algebra fees')
    })
  })

  return { dailyVolume, dailyFees, dailyUserFees: dailyFees.clone(1, 'Trading fees'), dailyRevenue, dailyProtocolRevenue: dailyRevenue, dailySupplySideRevenue }
}

const configs: Record<string, Record<string, any>> = {
  // BlotSwap V3 (https://blot.wtf): Uniswap V3 fork on Ink, factory listed on https://blot.wtf/docs/contracts, deployed at block
  // 40962646 (2026-03-25). Pools come from the TVL adapter's PoolCreated cache: DefiLlama-Adapters registries/uniswapV3.js 'blotswap-v3'.
  "blotswap-v3": {
    [CHAIN.INK]: { factory: '0x8FAacd578f247650dB8e8d6dEa8D4Cf0EEee5277', start: '2026-03-25', userFeesRatio: 1, protocolRevenueRatio: 0, dynamicProtocolFees: true, getRevenueRatio: blotSwapRevenueRatio },
  },
  "theorem": {
    // https://app.theorem.markets/markets, Algebra Integral fork (factory Pool event, 7-field Swap event). Factory deployed at block 24924425.
    [CHAIN.ETHEREUM]: { factory: '0xd265f57c36AC60d3F7931eC5c7396966F0C246A7', start: '2026-04-20', isAlgebraV3: true, poolCreatedEvent: algebraV3PoolCreatedEvent, swapEvent: algebraV2SwapEvent, customLogic: theoremCustomLogic },
  },
  "pepu-v3": {
    // Verified Uniswap V3 factory and pool source: https://pepuscan.com/api/v2/smart-contracts/0x5984B8BF2d4dB9C0aCB1d7924762e4474D80C807
    // Deployed 2025-06-05: https://pepuscan.com/tx/0xf703800d13f6989b1abd1dbcd6dab89e4e5d4e573d9093ef6e6cb169f1bfd6a6
    // volume only: fee split not documented
    [CHAIN.PEPU]: { factory: "0x5984B8BF2d4dB9C0aCB1d7924762e4474D80C807", start: "2025-06-05", customLogic: volumeOnly },
  },
  "goldstation-dex-v3": {
    // Factory and pool event interfaces: https://snowtrace.io/address/0xF72f4652785a5186EDF7b93a9cfd246FeFc0ef5c#code
    // Deployed 2024-11-07: https://snowtrace.io/tx/0xcf087063687e100f3250fe6e200cc7d6aaa5f8257ef1641be6ed76bd4af452bf
    // volume only: fee split not documented
    [CHAIN.AVAX]: { factory: '0xF72f4652785a5186EDF7b93a9cfd246FeFc0ef5c', start: '2024-11-07', swapEvent: protocolFeesSwapEvent, customLogic: volumeOnly },
  },
  "hydrex": {
    // Algebra Integral 1.2 factory, fees are tracked from Hydrex voter bribes in fees/hydrex
    [CHAIN.BASE]: { factory: '0x36077D39cdC65E1e3FB65810430E5b2c4D5fA29E', start: '2025-06-16', isAlgebraV3: true, poolCreatedEvent: algebraV3PoolCreatedEvent, swapEvent: algebraV3SwapEvent, customLogic: volumeOnly },
  },
  "krown-dex": {
    // Verified V3 factory and pool source: https://explorer-api.krown.network/api/v2/smart-contracts/0x10ba7a9b45267caf016028cd398e68a19632bed2
    // Deployed 2026-01-07: https://explorer-api.krown.network/api/v2/transactions/0x7182a58c522cac953b3987ce9cca35915dafc5477296817c04dd113dddba9d9c
    // volume only: fee split not documented
    [CHAIN.KROWN]: { factory: '0x10ba7a9b45267caf016028cd398e68a19632bed2', start: '2026-01-07', customLogic: volumeOnly },
  },
  "9inch-io-v3": {
    // Factory and pool event interface: https://scan.pulsechain.com/address/0xCfd33C867C9F031AadfF7939Cb8086Ee5ae88c41#code
    // Deployed 2024-05-13: https://scan.pulsechain.com/tx/0x2fa3349924d34fe12e182c0220f4fc8321fc994d245c1fbed397381290663d76
    // volume only: fee split not documented
    [CHAIN.PULSECHAIN]: { factory: '0xCfd33C867C9F031AadfF7939Cb8086Ee5ae88c41', start: '2024-05-13', swapEvent: protocolFeesSwapEvent, customLogic: volumeOnly },
  },
  "laminar": {
    // Verified factory and standard V3 pool events: https://sourcify.dev/server/v2/contract/999/0x40059a6f242c3de0e639693973004921b04d96ad?fields=all
    // Factory deployed at block 592235 on 2025-03-03; volume only: fee split varies by token and pool.
    [CHAIN.HYPERLIQUID]: { factory: '0x40059A6F242C3de0E639693973004921B04D96AD', start: '2025-03-03', customLogic: volumeOnly },
  },
  "mimoswap-v3": {
    // IoTeX V3 factory: https://docs.mimo.finance/mimo-v3/smart-contracts
    // Earliest cached PoolCreated: IoTeX block 27792282, 2024-01-08.
    // volume only: fee split not documented
    [CHAIN.IOTEX]: { factory: '0xF36788bF206f75F29f99Aa9d418fD8164b3B8198', start: '2024-01-08', customLogic: volumeOnly },
  },
  "liberty-swap": {
    // Verified factory, PoolCreated and pool Swap ABI: https://sourcify.dev/server/v2/contract/369/0x796fcbdc956b85797efe21145aa97599b7fb36a6?fields=all
    // Deployed at Pulse block 26620000 (2026-05-25); volume only: fee split not documented.
    [CHAIN.PULSECHAIN]: { factory: '0x796fcbDC956b85797EFe21145Aa97599B7FB36a6', start: '2026-05-25', swapEvent: protocolFeesSwapEvent, customLogic: volumeOnly },
  },
  "rocketswap-anubis-v3": {
    // V3 factory on Anubis: https://v3.rocketswap.org/contracts
    // Revenue allocation is unconfirmed, so only swap volume is exported.
    [CHAIN.ANUBI]: { factory: '0xbf1b0e9878e782c799010454c1A65ACd334f666F', start: '2026-10-10', customLogic: volumeOnly },
  },
  "bdex-v3": {
    // stock uniV3 fork on BOT Chain. Factory: https://dev-docs.botchain.ai/docs/DEX/contract-addresses/
    // fee tiers 500/2500/3000/10000; slot0().feeProtocol = 0 on every pool (https://scan.botchain.ai/address/0x1C51c173323ec11BB4e3C4fD2314c225Dc4b5419, checked 2026-09-22) => 100% of swap fees to LPs
    // blacklisted 78%/79% USDT/WBOT pools are traded only by bots funded from the pools' own LP wallet 0xf28c35BB0695138F426eeb47E151A7Fe84E74A46
    [CHAIN.BOT_CHAIN]: {
      factory: '0x1C51c173323ec11BB4e3C4fD2314c225Dc4b5419', start: '2026-02-26', userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0,
      blacklistPools: ['0xA7F845e602A87b400aDB3E9e332aE255ED690B94', '0x26266D805b5C995b5be16A1472aA5e5ba681d87D'],
    },
  },
  "vectaswap": {
    // stock uniV3 fork (byte-identical pools, standard PoolCreated and Swap events)
    // no protocol fee is switched on (factory feeProtocol = 0) => 100% of swap fees to LPs
    // same factory address on Arbitrum; add it there once pools trade
    [CHAIN.BASE]: { factory: '0xe84FA17C2Ea423E0dea3C986EE3E1560D684bb2d', start: '2026-10-29', userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0 },
  },
  "xflows": {
    [CHAIN.WAN]: { factory: '0xEB3e557f6FdcaBa8dC98BDA833E017866Fc168cb', start: '2024-07-04' },
  },
  "warpx-v3": {
    [CHAIN.MEGAETH]: { factory: '0xf67cF9d6FC433e97Ec39Ae4b7E4451B56B171C8a' },
  },
  "helios-v3": {
    // stock uniV3 fork, every pool initialized with feeProtocol = 68 => 25% of swap fees to protocol
    [CHAIN.RISE]: { factory: '0xbF30bD8567628Dc4E120b7536d051EaFaA3fD0fa', start: '2026-05-31', userFeesRatio: 1, revenueRatio: 0.25, protocolRevenueRatio: 0.25 },
  },
  "piperx-v3": {
    // replaces the goldsky subgraph adapter, which stopped writing rows in 2026-09
    // noStateReads: no keyless Story RPC serves past state since ~2026-11-03 (see storyhunt-v3), so filterPools' balanceOf
    // at the window block failed on all 73 calls; swap logs and the PoolCreated fee tiers need no state reads
    [CHAIN.STORY]: { factory: '0xb8c21e89983B5EcCD841846eA294c4c8a89718f1', start: '2025-02-12', noStateReads: true },
  },
  "mintswap": {
    [CHAIN.MINT]: { factory: '0x1f88BB455E02646224A0a65f3eb4B2FCb4fb8e49' },
  },
  "icecreamswap-v3": {
    [CHAIN.CORE]: { factory: '0xa8a3AAD4f592b7f30d6514ee9A863A4cEFF6531D' },
  },
  "monday-trade-spot": {
    [CHAIN.MONAD]: { factory: '0xc1e98d0a2a58fb8abd10ccc30a58efff4080aa21', start: "2025-11-13" },
  },
  "capricorn": {
    [CHAIN.MONAD]: { factory: '0x6B5F564339DbAd6b780249827f2198a841FEB7F3' },
  },
  "pinot-v3": {
    [CHAIN.MONAD]: { factory: '0x7716F310d62Aee3d009fd94067c627fe7E2f2aA9' },
  },
  "kura-v3": {
    [CHAIN.SEI]: { factory: '0xd0c54c480fD00DDa4DF1BbE041A6881f2F09111e', deadFrom: "2026-01-15" },
  },
  "kayen-v3": {
    // protocol share is slot0().feeProtocol, set per pool: 0 until 2026-09-08 (block 37361442), then 1/8, and 1/6 from 2026-09-21 (block 37736458)
    [CHAIN.CHILIZ]: { factory: '0x4bC8BDF50843Cc503E196Be4A9560134d358bb3C', userFeesRatio: 1, dynamicProtocolFees: true, getRevenueRatio: slot0AverageRevenueRatio },
  },
  "equalizer-cl": {
    [CHAIN.SONIC]: { factory: '0x7Ca1dCCFB4f49564b8f13E18a67747fd428F1C40' },
  },
  // migrated off deleted subgraph to on-chain logs; factory from DefiLlama-Adapters registries/uniswapV3.js
  // pancake-v3 style fork: pools emit Swap with protocolFeesToken0/1
  // noStateReads: filterPools' 277 balanceOf reads failed on every Viction RPC (only drpc keeps past state, rpc.viction.xyz and
  // thirdweb answer "missing trie node"), and per-pool getLogs trip rpc.viction.xyz's Cloudflare limit (~29 requests, then a
  // 600 s ban). One topic-only Swap scan per window needs no state and one request.
  "rabbitswap-v3": {
    [CHAIN.TOMOCHAIN]: { factory: '0x1F09b50e8cbAed8A157fEe28716d13AfE36A77E7', start: '2024-11-12', swapEvent: protocolFeesSwapEvent, userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0, noStateReads: true },
  },
  "ginsengswap": {
    [CHAIN.CONFLUX]: { factory: '0x62aa0294cb42aae39b7772313eadfa5d489146ec' },
  },
  "hardswap": {
    [CHAIN.KAVA]: { factory: '0xD6E4170C9097A5B5C85E8A39111bF37E47C90076' },
  },
  "keller-cl": {
    [CHAIN.SCROLL]: { factory: '0x952aC46B2586737df679e836d9B980E43E12B2d8', customLogic: kellerClCustomLogic },
  },
  "kittypunch-v3": {
    [CHAIN.FLOW]: { factory: '0xf331959366032a634c7cAcF5852fE01ffdB84Af0' },
  },
  "linehub-v3": {
    [CHAIN.LINEA]: { factory: '0x6c379d538f2f7cb642851e154a8e572d63238df4' },
  },
  "nuri-exchange-v2": {
    // 80% of swap fees to the protocol, 20% to LPs
    [CHAIN.SCROLL]: { factory: '0xAAA32926fcE6bE95ea2c51cB4Fcb60836D320C42', start: '2024-05-02', revenueRatio: 0.8 },
  },
  "sonex": {
    [CHAIN.SONEIUM]: { factory: '0x3E4ff8662820E3dec3DACDb66ef1FFad5Dc5Ab83' },
  },
  "voltage-v4": {
    [CHAIN.FUSE]: { factory: '0xccEdb990abBf0606Cf47e7C6A26e419931c7dc1F', poolCreatedEvent: algebraV3PoolCreatedEvent, swapEvent: algebraV3SwapEvent, isAlgebraV3: true },
  },
  "DerpDEX": {
    [CHAIN.ERA]: { factory: '0x52a1865eb6903bc777a02ae93159105015ca1517' },
    [CHAIN.BASE]: { factory: '0xeddef4273518b137cdbcb3a7fa1c6a688303dfe2' },
  },
  "agni-fi": {
    // PancakeV3-style pools: slot0().feeProtocol is a uint32 per-token cut in 1/10000ths (USDT0/WMNT 0.25% reads 0x0C800C80
    // = 32%, USDC/USDT0 0.01% reads 0x0CE40CE4 = 33%), so the cut each swap paid is read from its Swap log
    [CHAIN.MANTLE]: { factory: '0x25780dc8Fc3cfBD75F33bFDAB65e969b603b2035', swapEvent: protocolFeesSwapEvent, userFeesRatio: 1, protocolFeesInSwapEvent: true, getRevenueRatio: agniRevenueRatio },
  },
  "assetchain-swap": {
    [CHAIN.ASSETCHAIN]: { factory: '0xa9d53862D01190e78dDAf924a8F497b4F8bb5163' },
  },
  "chronos-v2": {
    [CHAIN.ARBITRUM]: { factory: '0x4Db9D624F67E00dbF8ef7AE0e0e8eE54aF1dee49' },
  },
  "crescent-swap": {
    [CHAIN.ARBITRUM]: { factory: '0x8219904A8683d06e38605276baCBf2D29aa764DD' },
  },
  "goblin-dex": {
    [CHAIN.SMARTBCH]: { factory: '0x08153648C209644a68ED4DC0aC06795F6563D17b' },
    [CHAIN.BSC]: { factory: '0x30D9e1f894FBc7d2227Dd2a017F955d5586b1e14' },
    [CHAIN.BASE]: { factory: '0xE82Fa4d4Ff25bad8B07c4d1ebd50e83180DD5eB8' },
  },
  "holdstation-swap": {
    [CHAIN.ERA]: { factory: '0x1153D1d27A558471eF051c5D2D075d7D07B84A07' },
    [CHAIN.BERACHAIN]: { factory: '0xCaca5910586473646F294d8FA5530cA9E8E3fc38' },
  },
  "monocerus": {
    [CHAIN.AVAX]: { factory: '0x8d312c2B300239B84c304B5af5A3D00cBF0803F6' },
    [CHAIN.MANTA]: { factory: '0x481F4b658d1447A9559B220640Fb79C2B993032A' },
  },
  "pearl-v2": {
    [CHAIN.REAL]: { factory: '0xeF0b0a33815146b599A8D4d3215B18447F2A8101' },
  },
  "throne-v3": {
    [CHAIN.BASE]: { factory: '0xe8839bf8175812691c6578c0fc80e721bc3e00fb' },
  },
  "unchain-x": {
    [CHAIN.BSC]: { factory: '0x82fA7b2Ce2A76C7888A9D3B0a81E0b2ecfd8d40c' },
  },
  "voltage-v3": {
    [CHAIN.FUSE]: { factory: '0xaD079548b3501C5F218c638A02aB18187F62b207' },
  },
  "warpgate": {
    [CHAIN.IMX]: { factory: '0x464Ea59a3AA5Ea35e961Ff8aA4CCC7183eAA197e' },
  },
  "apertureSwap": {
    [CHAIN.MANTA]: { factory: '0x5bd1F6735B80e58aAC88B8A94836854d3068a13a' },
  },
  "arthswap-v3": {
    [CHAIN.ASTAR]: { factory: '0x69E92b56e4BF4C0FFa2cFB087c7EA47E846a7244' },
  },
  "blasterswap-v3": {
    [CHAIN.BLAST]: { factory: '0x1A8027625C830aAC43aD82a3f7cD6D5fdCE89d78' },
  },
  "dtx-v3": {
    [CHAIN.TAIKO]: { factory: '0xfCA1AEf282A99390B62Ca8416a68F5747716260c' },
  },
  "taiko-swap": {
    [CHAIN.TAIKO]: { factory: '0x826d713e30f0bf09dd3219494a508e6b30327d4f', start: '2025-11-14', revenueRatio: 0 },
  },
  "kim-exchange-v3": {
    [CHAIN.MODE]: { factory: '0xB5F00c2C5f8821155D8ed27E31932CFD9DB3C5D5', isAlgebraV3: true, poolCreatedEvent: 'event Pool(address indexed token0,address indexed token1,address pool)' },
  },
  "moraswap-v3": {
    [CHAIN.NEON]: { factory: '0x58122246F7e33669cde3486Dd72f95c2e886E375' },
  },
  "scribe-exchange-v4": {
    [CHAIN.SCROLL]: { factory: '0xDc62aCDF75cc7EA4D93C69B2866d9642E79d5e2e', isAlgebraV3: true, poolCreatedEvent: 'event Pool(address indexed token0,address indexed token1,address pool)' },
  },
  "thruster-v3": {
    [CHAIN.BLAST]: { factory: '0x71b08f13B3c3aF35aAdEb3949AFEb1ded1016127' },
  },
  "vanillaswap-v3": {
    defichain_evm: { factory: '0x9C444DD15Fb0Ac0bA8E9fbB9dA7b9015F43b4Dc1', deadFrom: '2026-11-14' },
  },
  "xtrade": {
    [CHAIN.XLAYER]: { factory: '0x612D9EA08be59479B112D8d400C7F0A2E4aD4172', isAlgebraV3: true, poolCreatedEvent: 'event Pool(address indexed token0,address indexed token1,address pool)' },
  },
  "SwapX-algebra": {
    [CHAIN.SONIC]: { factory: '0x8121a3F8c4176E9765deEa0B95FA2BDfD3016794', start: "2024-12-24", isAlgebraV3: true },
  },
  "aethonswap": {
    [CHAIN.MONAD]: { factory: '0x05aA1d36F78D1242C40b3680d38EB1feE7060c20', poolCreatedEvent: algebraV3PoolCreatedEvent, swapEvent: algebraV3SwapEvent, isAlgebraV3: true },
  },
  // with fee ratios / options / methodology
  "squadswap-v3": {
    [CHAIN.BSC]: { factory: '0x009c4ef7C0e0Dd6bd1ea28417c01Ea16341367c3', userFeesRatio: 1, revenueRatio: 0.1, protocolRevenueRatio: 0.1 },
  },
  "maia-v3": {
    [CHAIN.METIS]: { factory: '0xf5fd18Cd5325904cC7141cB9Daca1F2F964B9927', userFeesRatio: 1, revenueRatio: 0.1, protocolRevenueRatio: 0.1, holdersRevenueRatio: 0, start: "2023-04-01" },
  },
  "hypertrade-v3": {
    [CHAIN.HYPERLIQUID]: { factory: '0x1Cd8363DfAdA19911f745BA984fce02b42c943bF', userFeesRatio: 1, revenueRatio: 0.143, protocolRevenueRatio: 0.143 },
  },
  "fluxion-network": {
    // blacklistedAddresses: EOAs funded by Bybit wallets that swap Bybit Alpha tokens through the Fluxion router (0x5628a59df0ecac3f3171f877a94beb26ba6dfaa0)
    // from 2026-03-04, mostly buy-and-sell loops during trading campaigns (e.g. KII/USDT0 in Oct 2026, KOR/USDT0 on 2026-11-04) at many times
    // the pools' liquidity; wash and incentive-farming volume, not organic
    [CHAIN.MANTLE]: { factory: '0xF883162Ed9c7E8EF604214c964c678E40c9B737C', start: '2025-11-17', userFeesRatio: 1, protocolRevenueRatio: 0, dynamicProtocolFees: true, getRevenueRatio: fluxionRevenueRatio, blacklistedAddresses: fluxionWashTraders },
  },
  "fusionx-v3": {
    [CHAIN.MANTLE]: { factory: '0x530d2766D1988CC1c000C8b7d00334c14B69AD71', start: '2023-07-13', userFeesRatio: 1, revenueRatio: 0.334, protocolRevenueRatio: 0.167, holdersRevenueRatio: 0.167 },
  },
  "octoswap-cl": {
    [CHAIN.MONAD]: { factory: '0x30Db57A29ACf3641dfc3885AF2e5f1F5A408D9CB', revenueRatio: 1 / 5, protocolRevenueRatio: 1 / 5 },
  },
  "prjx": {
    [CHAIN.HYPERLIQUID]: { factory: '0xff7b3e8c00e57ea31477c32a5b52a58eea47b072', revenueRatio: 0.143, protocolRevenueRatio: 0.143 },
  },
  "flowswap-v3": {
    [CHAIN.FLOW]: { factory: '0xca6d7Bb03334bBf135902e1d919a5feccb461632', userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0, holdersRevenueRatio: 0 },
  },
  "lynex": {
    [CHAIN.LINEA]: { factory: '0x622b2c98123D303ae067DB4925CD6282B3A08D0F', isAlgebraV2: true, poolCreatedEvent: algebraV3PoolCreatedEvent, swapEvent: algebraV2SwapEvent },
  },
  "squadswap-wow": {
    [CHAIN.BSC]: { factory: '0x10d8612D9D8269e322AB551C18a307cB4D6BC07B', userFeesRatio: 1, revenueRatio: 0.1, protocolRevenueRatio: 0.1, swapEvent: protocolFeesSwapEvent },
  },
  "datadex": {
    [CHAIN.VANA]: { factory: '0xc2a0d530e57B1275fbce908031DA636f95EA1E38', revenueRatio: 0.1, protocolRevenueRatio: 0.1 },
  },
  "shibaswap-v2": {
    [CHAIN.ETHEREUM]: { factory: '0xD9CE49caf7299DaF18ffFcB2b84a44fD33412509', start: "10-24-2024", userFeesRatio: 1, revenueRatio: 0 },
    [CHAIN.SHIBARIUM]: { factory: '0x2996B636663ddeBaE28742368ed47b57539C9600', start: "10-24-2024", userFeesRatio: 1, revenueRatio: 0 },
  },
  "swapmode-v3": {
    [CHAIN.MODE]: { factory: '0x6E36FC34eA123044F278d3a9F3819027B21c9c32', start: '2024-03-13', userFeesRatio: 1, revenueRatio: 0.64, protocolRevenueRatio: 0.64 },
  },
  "ultrasolid-v3": {
    // blacklistedAddresses: flash-loan contract that swapped 227k WHYPE through its own just-minted liquidity in the WHYPE/kHYPE
    // 0.01% pool on 2026-11-15 23:40 UTC (tx 0xaf60e514a9899e6838bc720ab83f17a7edf2f23e1e56b4ab4823a9aeed8177dd), not organic volume
    [CHAIN.HYPERLIQUID]: { factory: '0xD883a0B7889475d362CEA8fDf588266a3da554A1', blacklistedAddresses: ['0xbA0735019FA88C8e564d44df22A09818432EB43f'], swapEvent: 'event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)', poolCreatedEvent: 'event PoolCreated(address indexed token0, address indexed token1, uint24 indexed fee, int24 tickSpacing, address pool)', start: '2025-08-10', revenueRatio: 0, protocolRevenueRatio: 0, holdersRevenueRatio: 0, userFeesRatio: 1 },
  },
  "xswap-v3": {
    // pools send the slot0().feeProtocol share (1/10) of each swap fee to factory.treasury() during the swap, instead of accruing protocolFees
    [CHAIN.XDC]: { factory: '0x30F317A9EC0f0D06d5de0f8D248Ec3506b7E4a8A', userFeesRatio: 1, dynamicProtocolFees: true, getRevenueRatio: slot0AverageRevenueRatio },
  },
  "summitx-fi": {
    [CHAIN.CAMP]: { factory: '0xBa08235b05d06A8A27822faCF3BaBeF4f972BF7d', start: '2025-08-23', revenueRatio: 0, protocolRevenueRatio: 0, holdersRevenueRatio: 0 },
  },
  "thick": {
    [CHAIN.FANTOM]: { factory: '0xE6dA85feb3B4E0d6AEd95c41a125fba859bB9d24' },
    [CHAIN.ARBITRUM]: { factory: '0xE6dA85feb3B4E0d6AEd95c41a125fba859bB9d24' },
    [CHAIN.BASE]: { factory: '0xE6dA85feb3B4E0d6AEd95c41a125fba859bB9d24' },
    [CHAIN.SONIC]: { factory: '0xE6dA85feb3B4E0d6AEd95c41a125fba859bB9d24' },
  },
  "beamswap-v3": {
    [CHAIN.MOONBEAM]: { factory: '0xd118fa707147c54387b738f54838ea5dd4196e71', start: '2023-05-18', userFeesRatio: 1, revenueRatio: 0.16, protocolRevenueRatio: 0.14, holdersRevenueRatio: 0.02 },
  },
  "2thick": {
    [CHAIN.FANTOM]: { factory: '0x7Ca1dCCFB4f49564b8f13E18a67747fd428F1C40' },
    [CHAIN.BASE]: { factory: '0x7Ca1dCCFB4f49564b8f13E18a67747fd428F1C40' },
    [CHAIN.SONIC]: { factory: '0x7Ca1dCCFB4f49564b8f13E18a67747fd428F1C40' },
  },
  "doveswap": {
    [CHAIN.POLYGON_ZKEVM]: { factory: '0xde474db1fa59898bc91314328d29507acd0d593c', revenueRatio: 0.25, protocolRevenueRatio: 0.25 },
  },
  "supswap-v3": {
    [CHAIN.MODE]: { factory: '0xa0b018Fe0d00ed075fb9b0eEe26d25cf72e1F693', revenueRatio: 1 / 3, protocolRevenueRatio: 1 / 3, swapEvent: protocolFeesSwapEvent },
  },
  "moai-v3": {
    [CHAIN.XRPL_EVM]: { factory: '0x678100B9095848FCD4AE6C79A7D29c11815D07fe', revenueRatio: 0, protocolRevenueRatio: 0, holdersRevenueRatio: 0 },
  },
  "prism-dex": {
    [CHAIN.MEGAETH]: { factory: '0x1adb8f973373505bb206e0e5d87af8fb1f5514ef', userFeesRatio: 1, revenueRatio: 0.25, protocolRevenueRatio: 0.25, start: '2026-02-09', deadFrom: '2026-09-09' },
  },
  "parity-dex-cl": {
    [CHAIN.MONAD]: { factory: '0x2A6CE23C5017aF1b07B9c4E4014442aDE18Bd404', start: '2026-02-11' },
  },
  "swyrl-cl": {
    [CHAIN.MONAD]: { factory: '0x02a898F85a6984213Ac6d2577ff3406394172abf' },
  },
  "satsuma": {
    [CHAIN.CITREA]: { factory: '0x10253594A832f967994b44f33411940533302ACb', isAlgebraV3: true, start: "2026-01-17" },
  },
  "currentx-v3": {
    [CHAIN.MEGAETH]: { factory: '0x09cF8A0b9e8C89bff6d1ACbe1467e8E335Bdd03E', start: "2026-02-05", userFeesRatio: 0.75, revenueRatio: 0.25 },
  },
  "juiceswap": {
    [CHAIN.CITREA]: { factory: '0xd809b1285aDd8eeaF1B1566Bf31B2B4C4Bba8e82', start: "2026-01-29", userFeesRatio: 1, revenueRatio: 0 },
  },
  // migrated off deleted Goldsky subgraphs to on-chain logs; factories from DefiLlama-Adapters registries/uniswapV3.js
  "winnieswap": {
    [CHAIN.BERACHAIN]: { factory: '0x76fD9D07d5e4D889CAbED96884F15f7ebdcd6B63', start: "2025-07-07", userFeesRatio: 1, revenueRatio: 0 },
  },
  "fpex": {
    [CHAIN.FLARE]: { factory: '0xb06df504137c3f393f0f089ebcad5ae7db592c6f', start: "2025-07-01", userFeesRatio: 1, revenueRatio: 0 },
  },
  "koi-finance-cl": {
    [CHAIN.ERA]: { factory: '0x488A92576DA475f7429BC9dec9247045156144D3', start: '2023-03-23', userFeesRatio: 1 },
  },
  "zebra-v2": {
    [CHAIN.SCROLL]: { factory: '0x96a7F53f7636c93735bf85dE416A4Ace94B56Bd9', userFeesRatio: 1, revenueRatio: 0.25, protocolRevenueRatio: 0.25 },
  },
  "hybra-v3": {
    // blacklistedAddresses: flash-loan contract that swapped 227k WHYPE through its own just-minted liquidity in the WHYPE/kHYPE
    // 0.01% pool on 2026-11-15 23:39 UTC (tx 0x3b7361c708fff8988be9fded772d9a6c9f8dc4e4ddf1223bd6939fcb27f0e315), not organic volume
    [CHAIN.HYPERLIQUID]: { factory: '0x2dC0Ec0F0db8bAF250eCccF268D7dFbF59346E5E', blacklistedAddresses: ['0xbA0735019FA88C8e564d44df22A09818432EB43f'], userFeesRatio: 1, revenueRatio: 0.25, protocolRevenueRatio: 0.25 },
    [CHAIN.ROBINHOOD]: {
      factory: '0xCeFc5Da47d766Fb6b48Da92D75d66b3264593d0f', start: '2026-09-07', userFeesRatio: 1,
      protocolRevenueRatio: 0, dynamicProtocolFees: true,
      getRevenueRatio: ({ protocolFeeRatioToken0, protocolFeeRatioToken1 }: UniGetRevenueRatioProps) => {
        if (protocolFeeRatioToken0 === undefined || protocolFeeRatioToken0 !== protocolFeeRatioToken1)
          throw new Error('Hybra RH: asymmetric protocol fees require direction-specific accounting')
        return { _revenueRatio: protocolFeeRatioToken0, _protocolRevenueRatio: protocolFeeRatioToken0 }
      },
    },
  },
  // Kalos DEX (https://www.kalos.fun): the canonical Uniswap V3 contracts, deployed unmodified by Kalos on Kinetiq Elysium.
  // UniswapV3Factory created in block 915221 on 2026-11-05 (https://elysium.kinetiq.xyz/address/0x8C60243181370bDA9A7d1a45b1249A8263da0158),
  // fee tiers 0.01%, 0.05%, 0.3% and 1%. The protocol share is collected to the Kalos revenue splitter
  // 0xcA105395094Ceb27e6AfdA492c6379cBF468CDb8. Contracts: https://www.kalos.fun/learn/contracts
  "kalos-dex": {
    [CHAIN.ELYSIUM]: { factory: '0x8C60243181370bDA9A7d1a45b1249A8263da0158', start: '2026-11-05', userFeesRatio: 1, protocolRevenueRatio: 0, dynamicProtocolFees: true, getRevenueRatio: kalosDexRevenueRatio },
  },
  // StockiumSwap (https://stockium.fun, https://x.com/Stockium): Stockium's Uniswap V3 fork on Kinetiq Elysium, factory listed under
  // "StockiumSwap" in https://stockium.fun/docs. Created in block 42214 on 2026-10-29 by its owner 0x40269087501bd81eff75ced85cd2277580728b68;
  // fee tiers 0.01% to 7% (FeeAmountEnabled), first swap 2026-10-29 20:03 UTC. The docs give no split for these pools: the protocol
  // share is read per pool from slot0().feeProtocol (0 on every pool checked on 2026-11-12, so LPs earn all fees).
  "stockiumswap": {
    [CHAIN.ELYSIUM]: { factory: '0x4F66184A9FFabB7f7071D590C2c48DEDf41676f4', start: '2026-10-29', userFeesRatio: 1, protocolRevenueRatio: 0, dynamicProtocolFees: true, getRevenueRatio: stockiumSwapRevenueRatio },
  },
  // OwlSwap V3 (https://owlswap.app, https://x.com/OwlSwapDEX): unmodified Uniswap V3 fork (same init code hash 0xe34f…8b54), factories owned by
  // the OwlSwap Safe 0xfD87752Af1dAC08db68919a898a1dD913B33ae26. Protocol share read per pool from slot0().feeProtocol (6 = 1/6 on the BSC
  // OWL/USDT 1% pool, 0 on the other pools on 2026-11-19), collected to the OwlSwap FeeCollector. TVL: DefiLlama-Adapters registries/uniswapV3.js 'owlswap'.
  "owlswap": {
    [CHAIN.BSC]: { factory: '0x8d33DA172e5A27C9661286Ef1c9740de87Aa2F7B', start: '2026-10-29', userFeesRatio: 1, dynamicProtocolFees: true, getRevenueRatio: slot0AverageRevenueRatio },
    [CHAIN.OPTIMISM]: { factory: '0xe243794F0B40C9C98713be5a07F2eEbA61964fCc', start: '2026-11-18', userFeesRatio: 1, dynamicProtocolFees: true, getRevenueRatio: slot0AverageRevenueRatio },
    [CHAIN.POLYGON]: { factory: '0xe243794F0B40C9C98713be5a07F2eEbA61964fCc', start: '2026-11-18', userFeesRatio: 1, dynamicProtocolFees: true, getRevenueRatio: slot0AverageRevenueRatio },
    [CHAIN.AVAX]: { factory: '0xa03242Dd1e91f54A2104fC6F7D6e6745A9553503', start: '2026-11-18', userFeesRatio: 1, dynamicProtocolFees: true, getRevenueRatio: slot0AverageRevenueRatio },
    [CHAIN.ROBINHOOD]: { factory: '0x67CCfaCA25248cd5cC9efe4c40cDc4AB8a6a49CD', start: '2026-11-18', userFeesRatio: 1, dynamicProtocolFees: true, getRevenueRatio: slot0AverageRevenueRatio },
  },
  // SoneVibe V3: unmodified Uniswap V3 factories, https://github.com/SoneVibe/Lending/tree/main/docs/deployments
  "sonevibe-v3": {
    [CHAIN.BSC]: { factory: '0xE8F28c9702526A309EF7B74c3B9d7579861b5fe0', start: '2026-12-03', userFeesRatio: 1, protocolRevenueRatio: 0, dynamicProtocolFees: true, getRevenueRatio: slot0AverageRevenueRatio },
    [CHAIN.BASE]: { factory: '0xCe4a761e8673928E40F9C573777590b7d7e2212D', start: '2026-12-09', userFeesRatio: 1, protocolRevenueRatio: 0, dynamicProtocolFees: true, getRevenueRatio: slot0AverageRevenueRatio },
  },
  "superswap-v3": {
    [CHAIN.OPTIMISM]: { factory: '0xe52a36Bb76e8f40e1117db5Ff14Bd1f7b058B720', userFeesRatio: 1, revenueRatio: 0.8, protocolRevenueRatio: 0.8 },
  },
  "archfi": {
    [CHAIN.BOTANIX]: { factory: '0x57Fd247Ce7922067710452923806F52F4b1c2D34', isAlgebraV3: true, start: "2025-06-29", userFeesRatio: 1, poolCreatedEvent: algebraV3PoolCreatedEvent, swapEvent: algebraV2SwapEvent },
  },
  "echodex-v3": {
    [CHAIN.LINEA]: { factory: '0x559Fa53Be355835a038aC303A750E8788668636B', swapEvent: protocolFeesSwapEvent },
  },
  "butterxyz": {
    [CHAIN.MANTLE]: { factory: '0xEECa0a86431A7B42ca2Ee5F479832c3D4a4c2644', start: '2023-12-12' },
  },
  "firefly": {
    [CHAIN.MANTA]: { factory: '0x8666EF9DC0cA5336147f1B11f2C4fC2ecA809B95', start: '2024-04-01' },
  },
  "horiza": {
    [CHAIN.ARBITRUM]: { factory: '0x5b1C257B88537d1Ce2AF55a1760336288CcD28B6', start: '2024-01-07' },
  },
  "sparkdex-v3": {
    [CHAIN.FLARE]: { factory: '0xb3fB4f96175f6f9D716c17744e5A6d4BA9da8176', userFeesRatio: 1, revenueRatio: 0.075, protocolRevenueRatio: 0.025, holdersRevenueRatio: 0.05 },
  },
  "capybara-v3": {
    [CHAIN.KLAYTN]: { factory: '0xC4C8310080F209629EC4c349cb2A3c6720e1176D', start: '2025-01-01', userFeesRatio: 1, revenueRatio: 0.4, protocolRevenueRatio: 0.4, },
  },
  "reservoir-tools-clmm": {
    [CHAIN.ABSTRACT]: { factory: '0xA1160e73B63F322ae88cC2d8E700833e71D0b2a1', start: '2025-01-07', userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0, holdersRevenueRatio: 0 },
    // Ink is Uniswap's own v3 deployment (Uniswap/contracts deployments/json/57073.json; factory
    // owner is the CrossChainAccount forwarding from the Uniswap timelock), tracked in dexs/uniswap-v3.ts
    // [CHAIN.INK]: { factory: '0x640887A9ba3A9C53Ed27D0F7e8246A4F933f3424', start: '2025-01-07', userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0, holdersRevenueRatio: 0 },
    //[CHAIN.ZERO]: { factory: '0xA1160e73B63F322ae88cC2d8E700833e71D0b2a1', start: '2025-12-21', userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0, holdersRevenueRatio: 0 },
    [CHAIN.REDSTONE]: { factory: '0xece75613Aa9b1680f0421E5B2eF376DF68aa83Bb', start: '2025-01-07', userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0, holdersRevenueRatio: 0 },
  },
  "shapeswap-v3": {
    [CHAIN.SHAPE]: { factory: '0xeCf9288395797Da137f663a7DD0F0CDF918776F8', start: '2024-12-09', userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0, holdersRevenueRatio: 0 },
  },
  "enosys": {
    [CHAIN.FLARE]: { factory: '0x17AA157AC8C54034381b840Cb8f6bf7Fc355f0de', start: "2025-03-03", userFeesRatio: 1, protocolRevenueRatio: 0, dynamicProtocolFees: true, getRevenueRatio: enosysRevenueRatio },
    //[CHAIN.SONGBIRD]: { factory: '0x416F1CcBc55033Ae0133DA96F9096Fe8c2c17E7d', start: "2024-09-24", userFeesRatio: 1, revenueRatio: 0.1, protocolRevenueRatio: 0.1 },
  },
  "gliquid": {
    [CHAIN.HYPERLIQUID]: { factory: '0x10253594A832f967994b44f33411940533302ACb', isAlgebraV3: true, poolCreatedEvent: algebraV3PoolCreatedEvent, swapEvent: algebraV3SwapEvent, userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0, holdersRevenueRatio: 0 },
  },
  "hx-finance": {
    [CHAIN.HYPERLIQUID]: { factory: '0x41ba59415eC75AC4242dd157F2a7A282F1e75652', isAlgebraV3: true, poolCreatedEvent: algebraV3PoolCreatedEvent, swapEvent: algebraV2SwapEvent, userFeesRatio: 1, revenueRatio: 0.13, protocolRevenueRatio: 0.13 },
  },
  "swapsicle-v2": {
    [CHAIN.MANTLE]: { factory: '0xC848bc597903B4200b9427a3d7F61e3FF0553913', isAlgebraV3: true, start: '2023-10-13', poolCreatedEvent: algebraV3PoolCreatedEvent, swapEvent: algebraV2SwapEvent, userFeesRatio: 1, revenueRatio: 0.455, protocolRevenueRatio: 0.13, holdersRevenueRatio: 0.325 },
    [CHAIN.TELOS]: { factory: '0xA09BAbf9A48003ae9b9333966a8Bda94d820D0d9', isAlgebraV3: true, start: '2023-10-24', poolCreatedEvent: algebraV3PoolCreatedEvent, swapEvent: algebraV2SwapEvent, userFeesRatio: 1, revenueRatio: 0.455, protocolRevenueRatio: 0.13, holdersRevenueRatio: 0.325 },
    [CHAIN.TAIKO]: { factory: '0xBa90FC740a95A6997306255853959Bb284cb748a', isAlgebraV3: true, start: '2024-08-29', poolCreatedEvent: algebraV3PoolCreatedEvent, swapEvent: algebraV2SwapEvent, userFeesRatio: 1, revenueRatio: 0.455, protocolRevenueRatio: 0.13, holdersRevenueRatio: 0.325 },
  },
  "fenix-finance-v3": {
    [CHAIN.BLAST]: { factory: '0x7a44CD060afC1B6F4c80A2B9b37f4473E74E25Df', isAlgebraV3: true, poolCreatedEvent: algebraV3PoolCreatedEvent, swapEvent: algebraV2SwapEvent, userFeesRatio: 1, revenueRatio: 0.1, protocolRevenueRatio: 0.1 },
  },
  "wagmi": {
    [CHAIN.FANTOM]: { factory: '0xaf20f5f19698f1D19351028cd7103B63D30DE7d7', start: "2023-04-12", userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0 },
    [CHAIN.ETHEREUM]: { factory: '0xB9a14EE1cd3417f3AcC988F61650895151abde24', start: "2023-09-30", userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0 },
    [CHAIN.METIS]: { factory: '0x8112E18a34b63964388a3B2984037d6a2EFE5B8A', start: "2023-12-18", userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0 },
    [CHAIN.KAVA]: { factory: '0x0e0Ce4D450c705F8a0B6Dd9d5123e3df2787D16B', start: "2023-09-12", userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0 },
    [CHAIN.SONIC]: { factory: '0x56CFC796bC88C9c7e1b38C2b0aF9B7120B079aef', start: "2024-12-11", userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0 },
    [CHAIN.BASE]: { factory: '0x576A1301B42942537d38FB147895fE83fB418fD4', start: "2024-05-10", userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0 },
  },
  "spookyswap-v3": {
    [CHAIN.FANTOM]: { factory: '0x7928a2c48754501f3a8064765ECaE541daE5c3E6', start: '2023-11-22', userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0, holdersRevenueRatio: 0 },
    [CHAIN.SONIC]: { factory: '0x3D91B700252e0E3eE7805d12e048a988Ab69C8ad', start: '2024-12-12', userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0, holdersRevenueRatio: 0 },
  },
  "omni-exchange-v3": {
    [CHAIN.BASE]: { factory: '0xd6Ab0566e7E60B67c50AC73ddFf4e3DdcB829EC2', swapEvent: protocolFeesSwapEvent, userFeesRatio: 1, revenueRatio: 0.32, protocolRevenueRatio: 0.32, holdersRevenueRatio: 0 },
    [CHAIN.ARBITRUM]: { factory: '0xd6Ab0566e7E60B67c50AC73ddFf4e3DdcB829EC2', swapEvent: protocolFeesSwapEvent, userFeesRatio: 1, revenueRatio: 0.32, protocolRevenueRatio: 0.32, holdersRevenueRatio: 0 },
    [CHAIN.BSC]: { factory: '0xd6Ab0566e7E60B67c50AC73ddFf4e3DdcB829EC2', swapEvent: protocolFeesSwapEvent, userFeesRatio: 1, revenueRatio: 0.32, protocolRevenueRatio: 0.32, holdersRevenueRatio: 0 },
    [CHAIN.AVAX]: { factory: '0xd6Ab0566e7E60B67c50AC73ddFf4e3DdcB829EC2', swapEvent: protocolFeesSwapEvent, userFeesRatio: 1, revenueRatio: 0.32, protocolRevenueRatio: 0.32, holdersRevenueRatio: 0 },
    [CHAIN.OPTIMISM]: { factory: '0xd6Ab0566e7E60B67c50AC73ddFf4e3DdcB829EC2', swapEvent: protocolFeesSwapEvent, userFeesRatio: 1, revenueRatio: 0.32, protocolRevenueRatio: 0.32, holdersRevenueRatio: 0 },
    [CHAIN.SONIC]: { factory: '0xd6Ab0566e7E60B67c50AC73ddFf4e3DdcB829EC2', swapEvent: protocolFeesSwapEvent, userFeesRatio: 1, revenueRatio: 0.32, protocolRevenueRatio: 0.32, holdersRevenueRatio: 0 },
    [CHAIN.PLASMA]: { factory: '0xd6Ab0566e7E60B67c50AC73ddFf4e3DdcB829EC2', swapEvent: protocolFeesSwapEvent, userFeesRatio: 1, revenueRatio: 0.32, protocolRevenueRatio: 0.32, holdersRevenueRatio: 0 },
  },
  "syncswap-v3": {
    [CHAIN.ERA]: { factory: '0x9d63d318143cf14ff05f8aaa7491904a494e6f13', isAlgebraV3: true, start: '2023-03-23', poolCreatedEvent: 'event PoolCreated(address indexed token0, address indexed token1, int24 indexed tickSpacing, address pool)', userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0, holdersRevenueRatio: 0 },
    [CHAIN.LINEA]: { factory: '0xc5916f6cf441c72daa2e2c48afc7ce642eee6690', isAlgebraV3: true, start: '2023-07-19', poolCreatedEvent: 'event PoolCreated(address indexed token0, address indexed token1, int24 indexed tickSpacing, address pool)', userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0, holdersRevenueRatio: 0 },
    [CHAIN.SOPHON]: { factory: '0x0f6e27007e257e74c86522387bd071d561ba3c97', isAlgebraV3: true, start: '2024-12-16', poolCreatedEvent: 'event PoolCreated(address indexed token0, address indexed token1, int24 indexed tickSpacing, address pool)', userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0, holdersRevenueRatio: 0 },
  },
  'doma-dex-v3': {
    // stock uniV3 pools with the fee switch on since block 18009797 (2026-11-06): slot0().feeProtocol reads 170 (1/10 of each token's fee) on all pools, and
    // protocolFees() accrues, so the protocol share is read per pool
    [CHAIN.DOMA]: { factory: '0x2e50b586d5bcD04cb6125E028A6a669f7f3cF1C2', start: '2025-10-19', userFeesRatio: 1, dynamicProtocolFees: true, getRevenueRatio: slot0AverageRevenueRatio },
  },
  'etcswap-v3': {
    // ETCswapV3Pool.initialize hardcodes feeProtocol 68 (1/4 of each token's fee); no pool has emitted SetFeeProtocol since
    [CHAIN.ETHEREUM_CLASSIC]: { factory: '0x2624E907BcC04f93C8f29d7C7149a8700Ceb8cDC', start: '2024-06-04', noStateReads: true, userFeesRatio: 1, revenueRatio: 0.25, protocolRevenueRatio: 0.25 },
  },
  "virtus-protocol-cl": {
    [CHAIN.BASE]: {
      factory: '0x0e5Ab24beBdA7e5Bb3961f7E9b3532a83aE86B48',
      isAlgebraV3: true,
      poolCreatedEvent: "event PoolCreated(address indexed token0, address indexed token1, int24 indexed tickSpacing, address pool)",
      start: '2026-03-05', userFeesRatio: 1, revenueRatio: 1, holdersRevenueRatio: 1
    },
  },
  "sailfish": {
    [CHAIN.EDU_CHAIN]: {factory: '0x963A7f4eB46967A9fd3dFbabD354fC294FA2BF5C', userFeesRatio: 1, revenueRatio: 0.5, protocolRevenueRatio: 0.5}
  },
  "stableswap-xyz-v3": {
    [CHAIN.STABLE]: { factory: "0x88F0a512eF09175D456bc9547f914f48C013E4aA", extraKey: "v3", revenueRatio: 0, }
  },
  "ubeswap-v3": {
    [CHAIN.CELO]: { factory: '0x67FEa58D5a5a4162cED847E13c2c81c73bf8aeC4', start: '2024-05-20', userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0 },
  },
  'phlox': {
    [CHAIN.LUKSO]: { factory: '0xFce4C544f07E2ca758a179788fe56e6A2941E681', start: '2026-04-21', userFeesRatio: 1, revenueRatio: 0.2, protocolRevenueRatio: 0.2 }
  },
  'fluxflow-v3': {
    [CHAIN.FLUENT]: { factory: '0x69Be606be7Fd2d27C8f9821329c748c77d24FF4f', start: '2026-04-12', userFeesRatio: 1, revenueRatio: 0.1429, protocolRevenueRatio: 0.1429 },
  },
  "krokoswap-v3": {
    [CHAIN.KASPLEX]: { factory: '0x0dfb1Bb755d872EA1fa4d95E4ad0c2E6317Ce9B9', start: '2026-03-04', userFeesRatio: 1, revenueRatio: 0.25, protocolRevenueRatio: 0.25 },
  },
  "kublerx-v3": {
    [CHAIN.BITKUB]: { factory: '0xD679d310008A2595B8d3DeB83bb93EB23F9b0942', start: '2026-05-22', userFeesRatio: 1, revenueRatio: 0 },
  },
  "turbo": {
    [CHAIN.HYPERLIQUID]: { factory: '0xc72d2695A203696243Aa3EdD6CC98E43262E007E', start: '2026-05-30', userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0 },
  },
  "intrinsic": {
    [CHAIN.ROOTSTOCK]: { factory: '0x82dF0a279767021734EcE752979B34b3959C25D8', start: '2025-12-05', userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0 },
  },
  "bond": {
    [CHAIN.OG]: {factory: '0xBDDB3aCF0A90029a1e7ebC3F82C7D9391C429A75', start: "2026-05-09", userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0, holdersRevenueRatio: 0 },
  },
  "jaine": {
    [CHAIN.OG]: {factory: '0x9bdcA5798E52e592A08e3b34d3F18EeF76Af7ef4', start: "2025-09-20", userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0, holdersRevenueRatio: 0 },
  },
  "tradegpt": {
    // stock uniV3 pools with the fee switch turned on pool by pool since 2025-09-20 (W0G/USDC.e 0x2333... only from 2026-07-03):
    // slot0().feeProtocol reads 68 (1/4 of each token's fee) on most pools and 85 (1/5) on 0xDf0d..., and
    // protocolFees() accrues, so the protocol share is read per pool
    [CHAIN.OG]: {factory: '0x6F3945Ab27296D1D66D8EEb042ff1B4fb2E0CE70', start: "2025-09-19", userFeesRatio: 1, dynamicProtocolFees: true, getRevenueRatio: slot0AverageRevenueRatio },
  },
  "retro": {
    [CHAIN.POLYGON]: { factory: '0x91e1B99072f238352f59e58de875691e20Dc19c1', start: "2023-07-02", userFeesRatio: 1, revenueRatio: 0.1, protocolRevenueRatio: 0.1, holdersRevenueRatio: 0 },
  },
  "noxa-fi-v3": {
    //commented chains have no pools created so far
    [CHAIN.MEGAETH]: { factory: "0x1201EB5081eabc99b23DD952C1BFA5ea090d8779", start: "2025-11-13", userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0 },
    [CHAIN.MONAD]: { factory: "0x35af92183701E54f751f8b0376da7F9b151bf5A5", start: "2025-11-20", userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0 },
    //[CHAIN.BERACHAIN]: { factory: "0x0742d64925e4c78cb1baffce2fa1dceba8cf133c", start: "2025-02-04", userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0 },
    //[CHAIN.SONIC]: { factory: "0x630957Cf4582baDa8B583B5A9476a7108cFdE0A4", start: "2025-02-21", userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0 },
    //[CHAIN.SOMNIA]: { factory: "0x0742D64925E4C78cb1bAFfce2fA1dceBa8Cf133c", start: "2025-09-03", userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0 },
    //[CHAIN.OG]: { factory: "0xCd0BB681056b6Fc96E86a4cE0A9644B39bC90a53", start: "2025-09-22", userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0 },
    [CHAIN.PLASMA]: { factory: "0xE7d4E64079FE467A21801B36Ccc6D9B3F66BD372", start: "2025-09-25", userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0 },
    //[CHAIN.STABLE]: { factory: "0x8b051B804684A0914a62a22145206bE5AB022D8f", start: "2025-11-27", userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0 },
    [CHAIN.KATANA]: { factory: "0x0742D64925E4C78cb1bAFfce2fA1dceBa8Cf133c", start: "2025-06-17", userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0 },
    [CHAIN.HYPERLIQUID]: { factory: "0x0742d64925e4c78cb1baffce2fa1dceba8cf133c", start: "2025-02-18", userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0 },
  },
  "robinswap-v3": {
    [CHAIN.ROBINHOOD]: { factory: "0xea561e058313b96011e5070ca7d0f027a44e3748", start: "2026-07-09", userFeesRatio: 1, revenueRatio: 1 / 7, protocolRevenueRatio: 1 / 7 },
  },
  "parityswap-v3": {
    [CHAIN.ROBINHOOD]: { factory: "0xd479E71C45aEB1E846A7B549c346D62fE77B39bA", start: "2026-07-20", userFeesRatio: 1, revenueRatio: 1 / 4, protocolRevenueRatio: 1 / 4 },
  },
  "ouro-dex-v3": {
    // every pool has feeProtocol 4/4 (1/4 of swap fees to the protocol)
    [CHAIN.ROBINHOOD]: { factory: "0x9a8442cb89fE713ce7C2f22852e61fBFFeE97EcF", start: "2026-09-26", userFeesRatio: 1, revenueRatio: 1 / 4, protocolRevenueRatio: 1 / 4 },
  },
  'sheriff-v3': { 
    [CHAIN.ROBINHOOD]: { factory: '0x21Fd9aB06cc927E66013e89b045c26b3eDE7bB20', start: "2026-07-06", isAlgebraV3: true, userFeesRatio: 1, revenueRatio: 0.2, protocolRevenueRatio: 0.2 },
  },
  "abyss-dex": {
    // Uniswap V3 pool logic with a per-pool protocol fee denominator stored in slot0.feeProtocol (factory default 6, owner can change it per pool); the share goes to the factory's FeeVault
    [CHAIN.ROBINHOOD]: { factory: '0xe7feF2BC860B25bbdEB6F6AB96d88bAAa77ddad7', start: '2026-08-30', userFeesRatio: 1, dynamicProtocolFees: true, getRevenueRatio: slot0AverageRevenueRatio },
  },
  "wemix-v3": {
    [CHAIN.WEMIX]: { factory: '0x8EFf28B531B731814e4E4fFfa0F7Bd0FC50f370F', start: '2024-09-26', swapEvent: 'event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, int24 tickBefore)', userFeesRatio: 1, dynamicProtocolFees: true, getRevenueRatio: slot0AverageRevenueRatio },
  },
  "comet-swap-v3": {
    [CHAIN.ASTAR]: { factory: '0x2C1EEf5f87F4F3194FdAAfa20aE536b1bA49863b', start: '2026-02-05', userFeesRatio: 1, dynamicProtocolFees: true, getRevenueRatio: slot0AverageRevenueRatio },
  },
  "electroswap-v3": {
    [CHAIN.ELECTRONEUM]: { factory: '0xbF6Bcbe2be545135391777F3B4698be92E2EB8cA', userFeesRatio: 1, noStateReads: true },
  },
  "betterswap-v3": {
    [CHAIN.VECHAIN]: { factory: '0xf9f1722f95d036efbd1352d84e3a3755f8027b39', userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0, start: "2026-07-20", },
  },
  "communityv3": {
    // unmodified Uniswap V3 deployment (https://communityv3.org); factory owner burned to address(0) in
    // tx 0xa38a059cde03947573e4c9a5858ffecf076d3e4318a7c77d81659649c415635c, so feeProtocol can never be set => 100% of swap fees to LPs
    [CHAIN.ETHEREUM]: { factory: '0x00a38533c68327aBE0Cc265436e036066E2D6B38', start: '2026-09-03', userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0 },
  },
  "brownfi-clamm": {
    [CHAIN.HEMI]: { factory: '0x10253594A832f967994b44f33411940533302ACb', isAlgebraV3: true, poolCreatedEvent: algebraV3PoolCreatedEvent, swapEvent: algebraV2SwapEvent, userFeesRatio: 1, revenueRatio: 0.9, protocolRevenueRatio: 0.9 },
  },
  // Synthra V3 (synthra.org): deterministic-deployment factory, same address on every chain.
  // https://docs.synthra.org/docs/contract-addresses
  "synthra": {
    [CHAIN.ARC]: { factory: '0x6307fc239C7964942c1BfFE51930E55606619c74', start: "2026-09-16" },
    // Elysium factory listed in the docs above; created by 0xfd2301819c2064b7bd06212d22594ceb172c07bf (nonce 0, same deployer and
    // owner 0x20a32b077906feb43d5ecac7ef1425a48e25b4cc as on Arc) in block 105690 on 2026-10-31; first swap 2026-11-02 12:40 UTC
    [CHAIN.ELYSIUM]: { factory: '0x6307fc239C7964942c1BfFE51930E55606619c74', start: "2026-11-02" },
    // [CHAIN.ROBINHOOD]: factory '0x6307fc239C7964942c1BfFE51930E55606619c74', deployed 2026-07-14, no pools created so far
  },
  "unitflow-finance-v3": {
    // https://docs.unitflow.finance/docs/dev/contracts; first PoolCreated: Arc block 21163157 (2026-09-16).
    [CHAIN.ARC]: {
      factory: '0x5bfBCeb73d39F722B1cB83fD2F11736b28c1Be6d',
      start: '2026-09-16',
    },
  },
  "morFi": {
    // Algebra Integral fork on Morph; moved off subgraph.morfi.io (stalls indexing). Factory from TVL registry uniswapV3.js.
    // Pools have no fee() method: fee and community (protocol) fee are read from globalState().
    [CHAIN.MORPH]: {
      factory: '0x1be404c921ef85537233ef2be251a27583072861', start: '2024-10-29', isAlgebraV3: true, poolCreatedEvent: algebraV3PoolCreatedEvent, swapEvent: algebraV3SwapEvent,
      userFeesRatio: 1, algebraCommunityFee: true, holdersRevenueRatio: 0,
      getRevenueRatio: ({ communityFeeRatio }: any) => {
        if (communityFeeRatio === undefined) throw new Error('morFi: could not read pool community fee')
        return { _revenueRatio: communityFeeRatio, _protocolRevenueRatio: communityFeeRatio }
      },
    },
  },
  "vetrade-v3": {
    [CHAIN.VECHAIN]: {
      factory: "0xc2faf0f48fb7763b28e6f7e415c50b360cc1a096",
      start: "2026-10-11",
    },
  },
  "dragonswap-v3": {
    // https://docs.dgswap.io/products/fees: treasury takes 20% of swap fees on every pool
    [CHAIN.KLAYTN]: { factory: '0x7431A23897ecA6913D5c81666345D39F27d946A4', swapEvent: protocolFeesSwapEvent, revenueRatio: 0.2, protocolRevenueRatio: 0.2 },
  },
  "storyhunt-v3": {
    // on-chain swap logs; the app.storyhunt.xyz/api/graph subgraph proxy returns 404. Factory from DefiLlama-Adapters registries/uniswapV3.js
    // volume only: per-pool feeProtocol differs (0, 1/4, 1/5) so fees/revenue need their own review
    // noStateReads: since ~2026-11-03 every keyless Story/Data Network RPC (storyrpc.io, datarpc.io, thirdweb, publicnode, itrocket,
    // stakely, originstake, swiftnodes) keeps ~128 blocks (~5 min) of state and ankr needs a key, so filterPools' balanceOf at the
    // window block failed on all 5152 calls; swap logs stay available. 2026-11-07/08: core-leg volume of all pools $97 vs $96 top-42
    [CHAIN.STORY]: { factory: '0xa111dDbE973094F949D78Ad755cd560F8737B7e2', customLogic: volumeOnly, noStateReads: true },
  },
  "somnex-v3": {
    // uniV3 fork on Somnia; the api.subgraph.somnia.network subgraph no longer resolves. Factory = factory() of the Somnex V3 pools.
    // fetch is overridden below: pools come from its own PoolCreated scan and log requests are split under the Somnia RPC log cap
    [CHAIN.SOMNIA]: { factory: '0xDd594374a0fa18cd074ED61288f392eD1CCbaFfD', start: '2025-09-02' },
  },
  "baseswap-v3": {
    // Stock Uniswap V3 pools: protocol cut = 1/slot0.feeProtocol per pool, set by the factory owner
    // (FactoryManager 0x463112327576814f80da8d3632f7bad23c853a29) to 4/4 = 25% or left at 0/0; read at the day's block.
    // Collected to the treasury multisig 0xaf1823bacd8edda3b815180a61f8741fa4abc6dd, so all of it is protocol revenue.
    [CHAIN.BASE]: { factory: '0x38015d05f4fec8afe15d7cc0386a126574e8077b', start: '2023-07-28', userFeesRatio: 1, dynamicProtocolFees: true, getRevenueRatio: slot0AverageRevenueRatio },
  },
  "bulbaswap-v3": {
    // volume only here; fees/bulbaswap-v3.ts reads the per-pool protocol share
    [CHAIN.MORPH]: { factory: '0xFf8578C2949148A6F19b7958aE86CAAb2779CDDD', start: '2024-10-19', customLogic: volumeOnly },
  },
  "solidly-v3": {
    // 20% of swap fees to the protocol, paid to SOLID holders; pool fee is dynamic, read live from slot0
    [CHAIN.ETHEREUM]: { factory: '0x70Fe4a44EA505cFa3A57b95cF2862D4fd5F0f687', start: '2023-08-18', revenueRatio: 0.2, holdersRevenueRatio: 0.2, feeFromSlot0: true },
    [CHAIN.OPTIMISM]: { factory: '0x70fe4a44ea505cfa3a57b95cf2862d4fd5f0f687', start: '2024-01-24', revenueRatio: 0.2, holdersRevenueRatio: 0.2, feeFromSlot0: true },
    [CHAIN.BASE]: { factory: '0x70fe4a44ea505cfa3a57b95cf2862d4fd5f0f687', start: '2024-01-24', revenueRatio: 0.2, holdersRevenueRatio: 0.2, feeFromSlot0: true },
    [CHAIN.ARBITRUM]: { factory: '0x70fe4a44ea505cfa3a57b95cf2862d4fd5f0f687', start: '2024-01-24', revenueRatio: 0.2, holdersRevenueRatio: 0.2, feeFromSlot0: true },
    // [CHAIN.FANTOM]: { factory: '0x70fe4a44ea505cfa3a57b95cf2862d4fd5f0f687', start: '2024-01-24' },
    [CHAIN.SONIC]: { factory: '0x777fAca731b17E8847eBF175c94DbE9d81A8f630', start: '2024-12-17', revenueRatio: 0.2, holdersRevenueRatio: 0.2, feeFromSlot0: true },
  },
  "vapordex-v2": {
    [CHAIN.AVAX]: { factory: '0x62B672E531f8c11391019F6fba0b8B6143504169', start: '2023-10-17', revenueRatio: 0 },
  },
  "katana-v3": {
    [CHAIN.RONIN]: { factory: '0x1f0b70d9a137e3caef0ceacd312bc5f81da0cc0c', start: '2024-11-26', getRevenueRatio: katanaV3RevenueRatio },
  },
  "zkswap-v3": {
    [CHAIN.ERA]: { factory: '0x88add6a7e3c221e02f978b388a092c9fd8cd7850', start: '2024-11-18', swapEvent: protocolFeesSwapEvent, userFeesRatio: 1, getRevenueRatio: zkswapV3RevenueRatio },
    [CHAIN.SONIC]: { factory: '0x6d977fcc945261b80d128a5a91cbf9a9148032a4', start: '2025-04-09', swapEvent: protocolFeesSwapEvent, userFeesRatio: 1, getRevenueRatio: zkswapV3RevenueRatio },
    [CHAIN.MONAD]: { factory: '0xf5Cf2b71B8B368c84C4C4903AF453E790d392285', start: '2025-11-24', swapEvent: protocolFeesSwapEvent, userFeesRatio: 1, getRevenueRatio: zkswapV3RevenueRatio },
  },
  "pegasys-v3": {
    [CHAIN.ROLLUX]: { factory: '0xeAa20BEA58979386A7d37BAeb4C1522892c74640', start: '2023-06-30' },
  },
  "dackieswap": {
    [CHAIN.BASE]: { factory: '0x3D237AC6D2f425D2E890Cc99198818cc1FA48870', swapEvent: protocolFeesSwapEvent, userFeesRatio: 1, getRevenueRatio: dackieRevenueRatio },
    [CHAIN.OPTIMISM]: { factory: '0xc2BC7A73613B9bD5F373FE10B55C59a69F4D617B', swapEvent: protocolFeesSwapEvent, userFeesRatio: 1, getRevenueRatio: dackieRevenueRatio },
    [CHAIN.ARBITRUM]: { factory: '0xaedc38bd52b0380b2af4980948925734fd54fbf4', swapEvent: protocolFeesSwapEvent, userFeesRatio: 1, getRevenueRatio: dackieRevenueRatio },
    [CHAIN.BLAST]: { factory: '0xCFC8BfD74422472277fB5Bc4Ec8851d98Ecb2976', swapEvent: protocolFeesSwapEvent, userFeesRatio: 1, getRevenueRatio: dackieRevenueRatio },
    [CHAIN.MODE]: { factory: '0xc6f3966E5D08Ced98aC30f8B65BeAB5882Be54C7', swapEvent: protocolFeesSwapEvent, userFeesRatio: 1, getRevenueRatio: dackieRevenueRatio },
    [CHAIN.LINEA]: { factory: '0xc6255ec7CDb11C890d02EBfE77825976457B2470', swapEvent: protocolFeesSwapEvent, userFeesRatio: 1, getRevenueRatio: dackieRevenueRatio },
    // [CHAIN.XLAYER]: '0xc6f3966e5d08ced98ac30f8b65beab5882be54c7',
  },
  "9mm": {
    [CHAIN.PULSECHAIN]: { factory: '0xe50dbdc88e87a2c92984d794bcf3d1d76f619c68', start: '2024-12-19', swapEvent: protocolFeesSwapEvent, userFeesRatio: 1, getRevenueRatio: nineMmRevenueRatio },
    [CHAIN.BASE]: { factory: '0x7b72C4002EA7c276dd717B96b20f4956c5C904E7', start: '2024-12-19', swapEvent: protocolFeesSwapEvent, userFeesRatio: 1, getRevenueRatio: nineMmRevenueRatio },
    [CHAIN.SONIC]: { factory: '0x924aee3929C8A45aC9c41e9e9Cdf3eA761ca75e5', start: '2025-03-14', swapEvent: protocolFeesSwapEvent, userFeesRatio: 1, getRevenueRatio: nineMmRevenueRatio },
  },
}

const theoremMethodology = {
  Volume: "Value swapped across the Theorem (Algebra Integral) pools created by the Theorem factory on Ethereum, counting one side of each trade.",
  Fees: "Swap fees paid by traders. The fee is set per swap by each pool's plugin, so it is measured from the community fee the pool sets aside on every swap (3% of the swap fee) rather than from a fee tier.",
  UserFees: "Swap fees paid by traders.",
  Revenue: "The part of the community fee (3% of swap fees) kept by Theorem. The community vault currently pays all of it to Algebra, so this is zero.",
  ProtocolRevenue: "The part of the community fee (3% of swap fees) kept by Theorem. The community vault currently pays all of it to Algebra, so this is zero.",
  SupplySideRevenue: "Swap fees earned by liquidity providers (97%), plus the part of the community fee paid to Algebra.",
}

const methodologyMap: Record<string, any> = {
  "blotswap-v3": {
    Volume: "Swap volume of BlotSwap V3 pools on Ink, counted on one side of each swap.",
    Fees: "Swap fees paid by traders at each pool's fee tier (0.01%, 0.05%, 0.3% or 1%).",
    UserFees: "Swap fees paid by traders at each pool's fee tier (0.01%, 0.05%, 0.3% or 1%).",
    Revenue: "The protocol share of swap fees, read per pool from slot0().feeProtocol (0 on every pool checked on 2026-12-26).",
    ProtocolRevenue: "The protocol share of swap fees, read per pool from slot0().feeProtocol (0 on every pool checked on 2026-12-26).",
    SupplySideRevenue: "The rest of the swap fees, earned by liquidity providers.",
  },
  "electroswap-v3": {
    Volume: "Swap volume on ElectroSwap V3 pools on Electroneum that hold a major asset.",
    Fees: "Swap fees paid by traders, at each pool's fee tier.",
    UserFees: "Swap fees paid by traders, at each pool's fee tier.",
  },
  "theorem": theoremMethodology,
  "comet-swap-v3": {
    Volume: "Swap volume on CometSwap V3 pools on Astar.",
    Fees: "Swap fees paid by traders, at each pool's fee tier.",
    UserFees: "Swap fees paid by traders, at each pool's fee tier.",
    Revenue: "The protocol's share of swap fees, read from each pool; zero while no pool has a protocol fee switched on.",
    ProtocolRevenue: "The protocol's share of swap fees, read from each pool; zero while no pool has a protocol fee switched on.",
    SupplySideRevenue: "Swap fees left to liquidity providers after the protocol's share.",
  },
  "wemix-v3": {
    Volume: "Swap volume on WEMIX.FI V3 pools on WEMIX.",
    Fees: "Swap fees paid by traders, at each pool's fee tier.",
    UserFees: "Swap fees paid by traders, at each pool's fee tier.",
    Revenue: "The protocol's share of swap fees, read from each pool (one fifth on the pools checked).",
    ProtocolRevenue: "The protocol's share of swap fees, read from each pool (one fifth on the pools checked).",
    SupplySideRevenue: "Swap fees left to liquidity providers after the protocol's share.",
  },
  "abyss-dex": {
    Volume: "Swap volume on Abyss pools on Robinhood Chain.",
    Fees: "Swap fees paid by traders, at each pool's fee tier.",
    UserFees: "Swap fees paid by traders, at each pool's fee tier.",
    Revenue: "The protocol's share of swap fees, read from each pool (one sixth by default), sent to the Abyss fee vault.",
    ProtocolRevenue: "The protocol's share of swap fees, read from each pool (one sixth by default), sent to the Abyss fee vault.",
    SupplySideRevenue: "Swap fees left to liquidity providers after the protocol's share (five sixths by default).",
  },
  "enosys": {
    Fees: "Swap fees paid by traders in Enosys V3 pools, at the pool fee tier.",
    UserFees: "Swap fees paid by traders in Enosys V3 pools, at the pool fee tier.",
    Revenue: "The protocol share of the swap fees, set per pool by slot0().feeProtocol (10% from each pool's switch-on, 20% since 2026-01-30).",
    ProtocolRevenue: "The protocol share of the swap fees, set per pool by slot0().feeProtocol and collectable by the factory owner.",
    SupplySideRevenue: "The rest of the swap fees, earned by liquidity providers.",
  },
  "kalos-dex": {
    Volume: "Swap volume of the Kalos DEX pools (Uniswap V3 pools created by the Kalos factory), from their Swap events, counted on one side of each swap.",
    Fees: "Swap fees paid by traders in Kalos DEX pools, at the pool fee tier.",
    UserFees: "Swap fees paid by traders in Kalos DEX pools, at the pool fee tier.",
    Revenue: "The protocol share of the swap fees, set per pool (slot0().feeProtocol, 20% where Kalos switched it on), collected to the Kalos revenue splitter.",
    ProtocolRevenue: "The protocol share of the swap fees, set per pool (slot0().feeProtocol, 20% where Kalos switched it on), collected to the Kalos revenue splitter. Referral rewards are not deducted: referral codes are kept off chain and one weekly payout covers every Kalos product, so they cannot be attributed to a product on chain.",
    SupplySideRevenue: "The rest of the swap fees, earned by liquidity providers.",
  },
  "stockiumswap": {
    Volume: "Swap volume of the StockiumSwap pools (Uniswap V3 pools created by the StockiumSwap factory on Elysium), from their Swap events, counted on one side of each swap. Excludes Stockium launchpad trading on Uniswap V4.",
    Fees: "Swap fees paid by traders in StockiumSwap pools, at the pool fee tier.",
    UserFees: "Swap fees paid by traders in StockiumSwap pools, at the pool fee tier.",
    Revenue: "The protocol share of StockiumSwap pool swap fees, set per pool by slot0().feeProtocol (0 on every pool checked on 2026-11-12).",
    ProtocolRevenue: "The protocol share of StockiumSwap pool swap fees, set per pool by slot0().feeProtocol and collectable by the factory owner.",
    SupplySideRevenue: "The swap fees of StockiumSwap pools earned by liquidity providers.",
  },
  "owlswap": {
    Volume: "Swap volume of the OwlSwap V3 pools (Uniswap V3 pools created by the OwlSwap factories on BSC, Optimism, Polygon, Avalanche and Robinhood), from their Swap events.",
    Fees: "Swap fees paid by traders in OwlSwap V3 pools, at the pool fee tier.",
    UserFees: "Swap fees paid by traders in OwlSwap V3 pools, at the pool fee tier.",
    Revenue: "The protocol share of OwlSwap V3 pool swap fees, set per pool by slot0().feeProtocol.",
    ProtocolRevenue: "The protocol share of OwlSwap V3 pool swap fees, set per pool by slot0().feeProtocol and collected to the OwlSwap fee collector.",
    SupplySideRevenue: "The swap fees of OwlSwap V3 pools earned by liquidity providers.",
  },
  "sonevibe-v3": {
    Volume: "Swap volume of the SoneVibe V3 pools (Uniswap V3 pools created by the SoneVibe V3 factories on BSC and Base), from their Swap events, counted on one side of each swap. Excludes the SoneVibe V2 (VibeSwap) pairs, listed separately.",
    Fees: "Swap fees paid by traders in SoneVibe V3 pools, at the pool fee tier.",
    UserFees: "Swap fees paid by traders in SoneVibe V3 pools, at the pool fee tier.",
    Revenue: "The protocol share of SoneVibe V3 pool swap fees, set per pool by slot0().feeProtocol (0 until the factory owner turns it on).",
    ProtocolRevenue: "The protocol share of SoneVibe V3 pool swap fees, set per pool by slot0().feeProtocol and collectable by the factory owner.",
    SupplySideRevenue: "The swap fees of SoneVibe V3 pools earned by liquidity providers.",
  },
  "hydrex": {
    Volume: "Value swapped across the Hydrex Integral (Algebra Integral) pools created by the Hydrex factory on Base, counting one side of each trade. Pools launched through custom deployers are not included.",
  },
  "rocketswap-anubis-v3": {
    Volume: "Trading volume from RocketSwap V3 pools on Anubis, counting one token side of each pool swap and applying the shared Uniswap V3 pool filters. Excludes RocketSwap V2 pools.",
  },
  "unitflow-finance-v3": {
    Volume: "Trading volume from Unitflow V3 pools on Arc, counting one token side of each swap and applying the shared Uniswap V3 pool filters. Excludes V2.5 pools.",
    Fees: "Swap fees estimated from each pool's configured fee tier and one token side of each swap. Excludes V2.5 pools.",
  },
  "bdex-v3": {
    Volume: "Swap volume from BDEX V3 pools deployed via the V3 factory on BOT Chain, excluding two 78%/79% fee pools traded only by bots funded from their own liquidity provider.",
    Fees: "Users pay each pool's configured fee tier (0.05%, 0.25%, 0.3% or 1%) on every swap.",
    Revenue: "No protocol fee is taken (feeProtocol is 0 on every pool), all swap fees go to liquidity providers.",
    ProtocolRevenue: "No protocol fee is taken.",
    SupplySideRevenue: "100% of swap fees are distributed to liquidity providers.",
  },
  "vectaswap": {
    Volume: "Sum of the value of all swaps in VectaSwap V3 pools.",
    Fees: "Swap fees paid by traders (0.01%, 0.035%, 0.05%, 0.3% or 1% per pool).",
    UserFees: "Traders pay the pool's swap fee on every swap.",
    Revenue: "No protocol fee is charged on pool swaps: 0.",
    ProtocolRevenue: "No protocol fee is charged on pool swaps: 0.",
    SupplySideRevenue: "All swap fees go to liquidity providers.",
  },
  "betterswap-v3": {
    Volume: "Swap volume from all BetterSwap V3 pools deployed via the V3 factory.",
    Fees: "Users pay each pool's configured fee tier on every swap.",
    UserFees: "Equals total swap fees paid by users.",
    Revenue: "No protocol fee is taken, all swap fees go to liquidity providers.",
    ProtocolRevenue: "No protocol fee is taken.",
    SupplySideRevenue: "100% of swap fees are distributed to liquidity providers.",
  },
  "communityv3": {
    Volume: "Swap volume from all CommunityV3 pools deployed via the factory on Ethereum.",
    Fees: "Users pay each pool's configured fee tier (0.01% to 5%) on every swap.",
    UserFees: "Equals total swap fees paid by users.",
    Revenue: "No protocol fee is taken: the factory owner is burned, so feeProtocol can never be turned on.",
    ProtocolRevenue: "No protocol fee is taken.",
    SupplySideRevenue: "100% of swap fees are distributed to liquidity providers.",
  },
  "somnex-v3": {
    Volume: "Swap volume from all Somnex V3 pools deployed by the Somnex V3 factory on Somnia.",
    Fees: "Users pay each pool's fee tier (0.05%, 0.3%, 0.5% or 1%) on every swap.",
  },
  "prism-dex": {
    Volume: "Swap volume from all Prism DEX V3 pools deployed via the Prism DEX V3 factory.",
    Fees: "Users pay each pool's configured V3 fee tier on every swap.",
    UserFees: "Equals total swap fees paid by users.",
    Revenue: "When protocol fees are enabled on a pool, 25% of swap fees are counted as protocol revenue.",
    ProtocolRevenue: "When protocol fees are enabled on a pool, 25% of swap fees are counted as protocol revenue.",
    SupplySideRevenue: "When protocol fees are enabled on a pool, 75% of swap fees are distributed to LPs.",
  },
  "maia-v3": {
    UserFees: "User pays 0.01%, 0.05%, 0.30%, or 1% on each swap.",
    ProtocolRevenue: "Protocol receives 10% of fees.",
    SupplySideRevenue: "90% of user fees are distributed among LPs.",
    HoldersRevenue: "Holders have no revenue.",
  },
  "hypertrade-v3": {
    Fees: "Users pay trade fees on each swap.",
    UserFees: "Users pay trade fees on each swap.",
    Revenue: "Protocol receives 14.3% of trade fees.",
    ProtocolRevenue: "Protocol receives 14.3% of trade fees.",
    SupplySideRevenue: "Liquidity providers get 85.7% of trade fees.",
  },
  "doma-dex-v3": {
    Fees: "Swap fees paid by traders at each pool's fee tier.",
    UserFees: "Swap fees paid by traders at each pool's fee tier.",
    Revenue: "The protocol's per-pool share of swap fees: 10% on all pools since 2026-11-06, 0% before.",
    ProtocolRevenue: "The protocol's per-pool share of swap fees (10% on all pools since 2026-11-06, 0% before), collectable by the factory owner.",
    SupplySideRevenue: "Swap fees earned by liquidity providers: 90% of swap fees since 2026-11-06, all of them before.",
  },
  "etcswap-v3": {
    Fees: "Swap fees paid by traders at each pool's fee tier (0.01%, 0.05%, 0.3% or 1%).",
    UserFees: "Swap fees paid by traders at each pool's fee tier (0.01%, 0.05%, 0.3% or 1%).",
    Revenue: "25% of swap fees, set as the protocol share on every pool at creation.",
    ProtocolRevenue: "25% of swap fees, collected by the ETCswap factory owner.",
    SupplySideRevenue: "75% of swap fees, earned by liquidity providers.",
  },
  "tradegpt": {
    Fees: "Swap fees paid by traders at each pool's fee tier.",
    UserFees: "Swap fees paid by traders at each pool's fee tier.",
    Revenue: "The protocol's per-pool share of swap fees, switched on pool by pool since 2025-09-20: 25% on most pools, 20% on one, 0% on pools where it is off.",
    ProtocolRevenue: "The protocol's per-pool share of swap fees (25% on most pools, 20% on one, 0% where it is off, switched on pool by pool since 2025-09-20), collectable by the factory owner.",
    SupplySideRevenue: "Swap fees earned by liquidity providers: 75% on most pools, 80% on one, and all of them on pools where the protocol fee is off.",
  },
  "agni-fi": {
    Fees: "Swap fees paid by traders on Agni pools, at each pool's fee tier.",
    UserFees: "Swap fees paid by traders on Agni pools, at each pool's fee tier.",
    Revenue: "The protocol's share of swap fees, 32-34% depending on the pool's fee tier (33% on 0.01% pools, 34% on 0.05%, 32% on 0.25%), in place since launch.",
    ProtocolRevenue: "The protocol's 32-34% share of swap fees, collectable by Agni's factory owner wallet.",
    SupplySideRevenue: "The remaining 66-68% of swap fees, earned by liquidity providers.",
  },
  "fluxion-network": {
    Volume: 'Swap volume in Fluxion pools, excluding swaps by a listed set of wallets whose volume is wash or incentive-farming trading.',
    Fees: 'Users pay fees on every swap. Swaps by a listed set of wallets whose volume is wash or incentive-farming trading are excluded.',
    UserFees: 'Users pay fees on every swap. Swaps by a listed set of wallets whose volume is wash or incentive-farming trading are excluded.',
    Revenue: 'The protocol share of the swap fees, set per pool by slot0().feeProtocol (feeProtocol 4, i.e. 25%, on the active pools; 0 on pools not switched on yet). Swaps by a listed set of wallets whose volume is wash or incentive-farming trading are excluded.',
    ProtocolRevenue: 'The protocol share of the swap fees, set per pool by slot0().feeProtocol and collectable by the factory owner. Swaps by a listed set of wallets whose volume is wash or incentive-farming trading are excluded.',
    SupplySideRevenue: 'The rest of the swap fees, earned by liquidity providers. Swaps by a listed set of wallets whose volume is wash or incentive-farming trading are excluded.',
  },
  "fusionx-v3": {
    Fees: "Swap fees paid by users on each FusionX V3 pool.",
    UserFees: "Users pay each pool's configured V3 fee on every swap.",
    Revenue: "33.4% of swap fees are protocol-controlled revenue.",
    ProtocolRevenue: "16.7% of swap fees go to the protocol.",
    HoldersRevenue: "16.7% of swap fees go to token holders.",
    SupplySideRevenue: "66.6% of swap fees go to liquidity providers.",
  },
  "datadex": {
    Fees: "Swap fees collected from users on each trade.",
    Revenue: "Configurable portion of the swap fees collected from users.",
    ProtocolRevenue: "When set, the protocol receives a portion of trade fees.",
  },
  "thick": {
    UserFees: "Users pay trade fees on each swap.",
    ProtocolRevenue: "Protocol receives some % of trade fees.",
    SupplySideRevenue: "User fees minus Protocol fees.",
    HoldersRevenue: "ELITE Holders benefit from Protocol Revenue.",
  },
  "beamswap-v3": {
    UserFees: "User pays 0.01%, 0.05%, 0.3%, or 1% on each swap.",
    ProtocolRevenue: "Protocol receives 16% of fees.",
    SupplySideRevenue: "84% of user fees are distributed among LPs.",
    HoldersRevenue: "2% of fees distributed to GLINT token holders.",
  },
  "2thick": {
    UserFees: "Users pay trade fees on each swap.",
    ProtocolRevenue: "Protocol receives some % of trade fees.",
    SupplySideRevenue: "User fees minus Protocol fees.",
    HoldersRevenue: "ELITE Holders benefit from Protocol Revenue.",
  },
  "koi-finance-cl": {
    Fees: "Total swap fees paid by users.",
    UserFees: "Total swap fees paid by users.",
  },
  "zebra-v2": {
    Fees: "Users pay dynamic amount of fees per swap.",
    UserFees: "Users pay dynamic amount of fees per swap.",
    Revenue: "Zebra collects 25% revenue from swap fees.",
    ProtocolRevenue: "Zebra collects 25% revenue from swap fees.",
    SupplySideRevenue: "Zebra distributes 75% swap fees to LPs.",
  },
  "hybra-v3": {
    Volume: "Total swap volume on Hyperliquid and both Robinhood V3 factories.",
    Fees: "Swap fees paid by users at each pool's fixed fee tier.",
    UserFees: "Swap fees paid by users at each pool's fixed fee tier.",
    Revenue: "25% of swap fees on Hyperliquid; the per-pool protocol share at the window end on Robinhood.",
    ProtocolRevenue: "The protocol share of swap fees goes to the treasury.",
    SupplySideRevenue: "Swap fees less the protocol share.",
  },
  "superswap-v3": {
    Fees: "User pays 0.3% fees on each swap.",
    UserFees: "User pays 0.3% fees on each swap.",
    SupplySideRevenue: "LPs receive 20% of swap fees.",
    ProtocolRevenue: "Treasury receives 80% of swap fees.",
    Revenue: "Treasury receives 80% of swap fees.",
  },
  "sparkdex-v3": {
    Volume: "Total swap volume",
    Fees: "Swap fees paid by users.",
    UserFees: "Swap fees paid by users.",
    Revenue: "7.5% of the fees go to the protocol.",
    ProtocolRevenue: "2.5% of the fees go to the SparkDEX Foundation",
    HoldersRevenue: "5% of the fees are used in buybacks and burns of $SPRK",
    SupplySideRevenue: "87.5% of swap fees are distributed to LPs and 5% is distributed to $SPRK stakers",
  },
  "reservoir-tools-clmm": {
    Fees: "Swap fees paid by users on each trade.",
    UserFees: "User pays fees on each swap.",
    Revenue: "Protocol has no revenue.",
    ProtocolRevenue: "Protocol has no revenue.",
    SupplySideRevenue: "All user fees are distributed among LPs.",
    HoldersRevenue: "Holders have no revenue.",
  },
  "shapeswap-v3": {
    Fees: "Swap fees paid by users on each trade.",
    UserFees: "User pays fees on each swap.",
    Revenue: "Protocol has no revenue.",
    ProtocolRevenue: "Protocol has no revenue.",
    SupplySideRevenue: "All user fees are distributed among LPs.",
    HoldersRevenue: "Holders have no revenue.",
  },
  "gliquid": {
    Volume: "Total users swap volume.",
    Fees: "Swap fees paid by users.",
    UserFees: "Swap fees paid by users.",
    Revenue: "13% swap fees distributed to Gliquid and Algebra team.",
    ProtocolRevenue: "Gliquid team collects 10% swap fees.",
    SupplySideRevenue: "87% swap fees distributed to LPs",
    HoldersRevenue: "No revenue for token holders.",
  },
  "hx-finance": {
    Volume: "Total trading volume on HX Finance DEX",
    Fees: "Trading fees collected from swap transactions",
    UserFees: "Trading fees collected from swap transactions",
    Revenue: "Protocol revenue from trading fees (13% or pool-specific community fee)",
    ProtocolRevenue: "Protocol revenue from trading fees (13% or pool-specific community fee)",
    SupplySideRevenue: "Fees distributed to liquidity providers (87% or remainder after protocol fee)",
  },
  "swapsicle-v2": {
    Fees: "Users pay 0.25% per swap.",
    UserFees: "Users pay 0.25% per swap.",
    Revenue: "Protocol collects 32% swap fees for protocol treasury and tokens buy back.",
    ProtocolRevenue: "Protocol collects 12% swap fees for protocol treasury.",
    HoldersRevenue: "Protocol collects 20% swap fees for token buy back.",
    SupplySideRevenue: "Protocol distributes 68% swap fees to LPs.",
  },
  "fenix-finance-v3": {
    Fees: "Users pay fees per swap.",
    UserFees: "Users pay 0.1% per swap.",
    Revenue: "Protocol collects 10% swap fees.",
    ProtocolRevenue: "Protocol collects 10% swap fees.",
    SupplySideRevenue: "90% swap fees distributes to LPs.",
  },
  "wagmi": {
    Fees: "Users paid 0.05%, 0.15%, 0.30%, or 1% per swap.",
    UserFees: "Users paid 0.05%, 0.15%, 0.30%, or 1% per swap.",
    SupplySideRevenue: "All swap fees go to LPs.",
    Revenue: "No revenue from swap fees.",
    ProtocolRevenue: "No revenue from swap fees.",
  },
  "spookyswap-v3": {
    Fees: "Each pool charge between 0.01% to 1% fee",
    UserFees: "Users pay between 0.01% to 1% fee",
    Revenue: "0 to 15% of the fee goes to treasury",
    HoldersRevenue: "Share of swap fee goes to xBOO stakers.",
    ProtocolRevenue: "Treasury receives a share of the fees",
    SupplySideRevenue: "Liquidity providers get most of the fees of all trades in their pools",
  },
  "omni-exchange-v3": {
    Fees: "swap fees paid by users.",
    UserFees: "swap fees paid by users.",
    Revenue: "Protocol share from swap fees",
    ProtocolRevenue: "Protocol share from swap fees",
    HoldersRevenue: "No Holder Revenue",
    SupplySideRevenue: "Liquidity providers share fromswap fees",
  },
  "syncswap-v3": {
    Fees: "Swap fees from paid by users.",
    UserFees: "User pays fees on each swap.",
    Revenue: "Protocol have no revenue.",
    ProtocolRevenue: "Protocol have no revenue.",
    SupplySideRevenue: "All user fees are distributed among LPs.",
    HoldersRevenue: "Holders have no revenue.",
  },
  "dragonswap-v3": {
    UserFees: "User pays fees on each swap based pool tier: 0.01%, 0.05%, 0.1%, 0.20%, 0.50%, and 1%.",
    ProtocolRevenue: "Treasury receives 20% of fees each swap.",
    SupplySideRevenue: "LPs receive 80% of the fees.",
    Revenue: "Treasury receives 20% of fees each swap.",
    Fees: "User pays fees on each swap based pool tier: 0.01%, 0.05%, 0.1%, 0.20%, 0.50%, and 1%."
  },
  "baseswap-v3": {
    Fees: "Swap fees paid by traders at each pool's fee tier.",
    UserFees: "Swap fees paid by traders at each pool's fee tier.",
    Revenue: "Share of swap fees kept by the protocol, read per pool from slot0.feeProtocol (25% on pools where it is enabled, 0% otherwise).",
    ProtocolRevenue: "All of the protocol's share: it is collected by the FactoryManager and sent to the treasury multisig.",
    SupplySideRevenue: "The rest of the swap fees, kept by liquidity providers.",
  },
  "bulbaswap-v3": {
    Volume: "Sum of the value of all token swaps across BulbaSwap V3 pools.",
  },
  "katana-v3": {
    Fees: "Total trading fees - sum of LP fees and protocol fees. LP fees vary by pool type (0.25% for most pools, with some special pools having different rates). Protocol fees are 0.05% for most pools.",
    Revenue: "Protocol fees collected by Katana - 0.05% of each trade for most pools",
    ProtocolRevenue: "Protocol fees collected by Katana - 0.05% of each trade for most pools",
    SupplySideRevenue: "Fees distributed to LPs - 0.25% of each trade for most pools",
    UserFees: "Same as Fees - total trading fees paid by users"
  },
  "zkswap-v3": {
    Fees: "A trading fee, depending on the fee tier of the CL pool, is collected.",
    UserFees: "Users pay a percentage of the volume, which equal to the pool fee tier, for each swap.",
    Revenue: "Approximately 33% of the fees go to the protocol.",
    ProtocolRevenue: "Approximately 33% of the fees go to the protocol.",
    SupplySideRevenue: "Approximately 67% of the fees are distributed to liquidity providers (ZFLP token holders).",
  },
  "dackieswap": {
    Fees: "Total trading fees - sum of LP fees and protocol fees. LP fees vary by pool type (0.25% for most pools, with some special pools having different rates). Protocol fees are 0.05% for most pools.",
    UserFees: "Same as Fees - total trading fees paid by users",
    Revenue: "Protocol fees collected by DackieSwap - 0.05% of each trade for most pools",
    SupplySideRevenue: "Fees distributed to LPs - 0.25% of each trade for most pools",
    ProtocolRevenue: "Protocol fees collected by DackieSwap - 0.05% of each trade for most pools",
  },
  "9mm": {
    Volume: 'Swap volume from all 9mm V3 pools deployed by the V3 factory.',
    Fees: "Traders pay each pool's configured fee tier on every swap.",
    Revenue: 'Share of the swap fee the pool keeps for the protocol, set from its fee tier: 33% on the 0.01% tier, 34% on 0.05%, 32% on 0.25% and 1%.',
    ProtocolRevenue: 'Half of the revenue, the share that stays with the protocol.',
    HoldersRevenue: 'The other half of the revenue, passed on to token holders.',
    SupplySideRevenue: 'The rest of the swap fee, kept by the liquidity providers.',
  },
  "nuri-exchange-v2": {
    Fees: "Swap fees paid by traders at each pool's fee tier.",
    Revenue: "80% of swap fees go to the protocol.",
    SupplySideRevenue: "20% of swap fees go to liquidity providers.",
  },
  "xswap-v3": {
    Volume: "Swap volume on XSwap V3 pools on XDC.",
    Fees: "Swap fees paid by traders, at each pool's fee tier.",
    UserFees: "Swap fees paid by traders, at each pool's fee tier.",
    Revenue: "The protocol's share of swap fees, read from each pool (one tenth on every pool with swaps), sent to the XSwap treasury on each swap.",
    ProtocolRevenue: "The protocol's share of swap fees, read from each pool (one tenth on every pool with swaps), sent to the XSwap treasury on each swap.",
    SupplySideRevenue: "Swap fees left to liquidity providers after the protocol's share.",
  },
  "kayen-v3": {
    Volume: "Swap volume on Kayen V3 pools on Chiliz.",
    Fees: "Swap fees paid by traders, at each pool's fee tier.",
    UserFees: "Swap fees paid by traders, at each pool's fee tier.",
    Revenue: "The protocol's share of swap fees, read from each pool: zero before 2026-09-08, then one eighth and, from 2026-09-21, one sixth on the pools switched on.",
    ProtocolRevenue: "The protocol's share of swap fees, read from each pool and collected by the protocol.",
    SupplySideRevenue: "Swap fees left to liquidity providers after the protocol's share.",
  },
  "cleopatra-exchange": {
    Fees: "User pays 0.05%, 0.30%, or 1% on each swap.",
    UserFees: "User pays 0.05%, 0.30%, or 1% on each swap.",
    Revenue: "80% of swap fees, split between token holders and the protocol treasury.",
    ProtocolRevenue: "8% of swap fees go to the protocol treasury.",
    HoldersRevenue: "72% of swap fees are distributed among holders.",
    SupplySideRevenue: "20% of swap fees go to liquidity providers.",
  },
}

const startMap: Record<string, string | number> = {
  "lynex": '2023-08-07',
  "zebra-v2": '2023-11-16',
  "hybra-v3": '2025-06-23',
  "echodex-v3": '2023-04-09',
  "sparkdex-v3": '2024-06-27',
  "gliquid": '2025-02-06',
  "hx-finance": '2025-08-01',
  "omni-exchange-v3": '2025-07-15',
}

// Fees-specific configs (same protocol name may have different config for fees vs dexs)
const feesConfigs: Record<string, Record<string, any>> = {
  "thick": {
    [CHAIN.FANTOM]: { factory: '0xE6dA85feb3B4E0d6AEd95c41a125fba859bB9d24' },
    [CHAIN.ARBITRUM]: { factory: '0xE6dA85feb3B4E0d6AEd95c41a125fba859bB9d24' },
    [CHAIN.BASE]: { factory: '0xE6dA85feb3B4E0d6AEd95c41a125fba859bB9d24' },
    [CHAIN.SONIC]: { factory: '0xE6dA85feb3B4E0d6AEd95c41a125fba859bB9d24' },
  },
  "2thick": {
    [CHAIN.FANTOM]: { factory: '0xE6dA85feb3B4E0d6AEd95c41a125fba859bB9d24' },
    [CHAIN.BASE]: { factory: '0xE6dA85feb3B4E0d6AEd95c41a125fba859bB9d24' },
    [CHAIN.SONIC]: { factory: '0xE6dA85feb3B4E0d6AEd95c41a125fba859bB9d24' },
  },
  "cleopatra-exchange": {
    // 80% of swap fees to the protocol: 72% to holders, 8% to the treasury; 20% to LPs
    [CHAIN.MANTLE]: { factory: '0xAAA32926fcE6bE95ea2c51cB4Fcb60836D320C42', start: '2024-01-04', userFeesRatio: 1, revenueRatio: 0.8, protocolRevenueRatio: 0.08, holdersRevenueRatio: 0.72 },
  },
}

const feesMethodologyMap: Record<string, any> = {
  "thick": {
    UserFees: "Traders using Thick Liquidiy pay a Trading fee on each swap. Includes Flash Loan Fees.",
    Fees: "Net Trading fees paid is the Sum of fees sent to LP & Protocol Fees",
    Revenue: "A variable % of the trading fee is collected as Protocol Fees.",
    ProtocolRevenue: "100% of Revenue is collected by Protocol Treasury.",
    HoldersRevenue: "100% of Revenue is used to buyback ELITE.",
    SupplySideRevenue: "The portion of trading fees paid to liquidity providers.",
  },
  "2thick": {
    UserFees: "Traders using 2Thick Liquidiy pay a Trading fee on each swap. Includes Flash Loan Fees.",
    Fees: "Net Trading fees paid is the Sum of fees sent to LP & Protocol Fees",
    Revenue: "A variable % of the trading fee is collected as Protocol Fees.",
    ProtocolRevenue: "100% of Revenue is collected by Protocol Treasury.",
    HoldersRevenue: "100% of Revenue is used to buyback ELITE.",
    SupplySideRevenue: "The portion of trading fees paid to liquidity providers.",
  },
}

// Build dex protocols
const protocols: Record<string, any> = {}
for (const [name, config] of Object.entries(configs)) {
  const adapter = uniV3Exports(config)
  adapter.skipBreakdownValidation = true // allow old protocols return only fees
  if (methodologyMap[name]) adapter.methodology = methodologyMap[name]
  if (startMap[name] !== undefined) (adapter as any).start = startMap[name]
  protocols[name] = adapter
}

protocols['unitflow-finance-v3'].breakdownMethodology = {
  Fees: { 'Token Swap Fees': methodologyMap['unitflow-finance-v3'].Fees },
}
// feeProtocol is owner-settable; omit revenue until its historical split is accounted for.
protocols['unitflow-finance-v3'].skipBreakdownValidation = true

// Build fees protocols
const feesProtocols: Record<string, any> = {}
for (const [name, config] of Object.entries(feesConfigs)) {
  const adapter = uniV3Exports(config)
  adapter.skipBreakdownValidation = true // allow old protocols return only fees
  if (feesMethodologyMap[name]) adapter.methodology = feesMethodologyMap[name]
  if (methodologyMap[name]) adapter.methodology = methodologyMap[name]
  if (startMap[name] !== undefined) (adapter as any).start = startMap[name]
  feesProtocols[name] = adapter
}

protocols['bdex-v3'].breakdownMethodology = {
  Fees: { 'Token Swap Fees': methodologyMap['bdex-v3'].Fees },
  UserFees: { 'Trading fees': 'Equals total swap fees paid by users.' },
  Revenue: { 'Protocol fees': methodologyMap['bdex-v3'].Revenue },
  ProtocolRevenue: { 'Protocol fees': methodologyMap['bdex-v3'].ProtocolRevenue },
  SupplySideRevenue: { 'LP fees': methodologyMap['bdex-v3'].SupplySideRevenue },
}

protocols['vectaswap'].breakdownMethodology = {
  Fees: { 'Token Swap Fees': methodologyMap['vectaswap'].Fees },
  UserFees: { 'Trading fees': methodologyMap['vectaswap'].UserFees },
  Revenue: { 'Protocol fees': methodologyMap['vectaswap'].Revenue },
  ProtocolRevenue: { 'Protocol fees': methodologyMap['vectaswap'].ProtocolRevenue },
  SupplySideRevenue: { 'LP fees': methodologyMap['vectaswap'].SupplySideRevenue },
}

protocols['baseswap-v3'].breakdownMethodology = {
  Fees: { 'Token Swap Fees': "Swap fees paid by traders at each pool's fee tier." },
  UserFees: { 'Trading fees': "Swap fees paid by traders at each pool's fee tier." },
  Revenue: { 'Protocol fees': "Per-pool protocol share of swap fees, from slot0.feeProtocol." },
  ProtocolRevenue: { 'Protocol fees': "Per-pool protocol share of swap fees, sent to the treasury." },
  SupplySideRevenue: { 'LP fees': "Swap fees left to liquidity providers after the protocol share." },
}

protocols['9mm'].breakdownMethodology = {
  Fees: { 'Token Swap Fees': "Pool fee tier applied to the amount swapped in." },
  UserFees: { 'Trading fees': 'Swap fees paid by traders, all of the swap fee.' },
  Revenue: { 'Protocol fees': 'Share of the swap fee the pool keeps, set from its fee tier.' },
  ProtocolRevenue: { 'Protocol fees': 'Half of the kept share, retained by the protocol.' },
  HoldersRevenue: { 'Tokenholder fees': 'The other half of the kept share, passed on to token holders.' },
  SupplySideRevenue: { 'LP fees': 'Swap fee left after the protocol share, kept by the liquidity providers.' },
}
// the shared PoolCreated cache for this factory only holds pools created from 2026-10-06, so take the pools from the window's swaps
protocols['9mm'].adapter[CHAIN.PULSECHAIN].fetch = async (options: FetchOptions) => {
  const config = configs['9mm'][CHAIN.PULSECHAIN]
  const pools = await getPoolsFromSwapLogs(options, config.factory, config.swapEvent)
  return getUniV3LogAdapter({ ...config, factory: undefined, pools })(options)
}

feesProtocols['cleopatra-exchange'].breakdownMethodology = {
  Fees: { 'Token Swap Fees': 'Fees paid by users on each swap, with variable rates of 0.05%, 0.30%, or 1% depending on pool tier' },
  UserFees: { 'Trading fees': 'Fees paid by users on each swap.' },
  Revenue: { 'Protocol fees': 'Portion of swap fees kept by the protocol (80% of total), split between token holders and protocol treasury' },
  ProtocolRevenue: { 'Protocol fees': 'Portion of swap fees retained by protocol treasury (8% of total fees)' },
  HoldersRevenue: { 'Tokenholder fees': 'Portion of swap fees distributed to token holders (72% of total fees)' },
  SupplySideRevenue: { 'LP fees': 'Portion of swap fees distributed to liquidity providers (20% of total fees)' },
}

protocols['xswap-v3'].breakdownMethodology = {
  Fees: { 'Token Swap Fees': methodologyMap['xswap-v3'].Fees },
  UserFees: { 'Trading fees': methodologyMap['xswap-v3'].UserFees },
  Revenue: { 'Protocol fees': methodologyMap['xswap-v3'].Revenue },
  ProtocolRevenue: { 'Protocol fees': methodologyMap['xswap-v3'].ProtocolRevenue },
  SupplySideRevenue: { 'LP fees': methodologyMap['xswap-v3'].SupplySideRevenue },
}

protocols['kayen-v3'].breakdownMethodology = {
  Fees: { 'Token Swap Fees': methodologyMap['kayen-v3'].Fees },
  UserFees: { 'Trading fees': methodologyMap['kayen-v3'].UserFees },
  Revenue: { 'Protocol fees': methodologyMap['kayen-v3'].Revenue },
  ProtocolRevenue: { 'Protocol fees': methodologyMap['kayen-v3'].ProtocolRevenue },
  SupplySideRevenue: { 'LP fees': methodologyMap['kayen-v3'].SupplySideRevenue },
}

protocols['communityv3'].breakdownMethodology = {
  Fees: { 'Token Swap Fees': methodologyMap['communityv3'].Fees },
  UserFees: { 'Trading fees': methodologyMap['communityv3'].UserFees },
  Revenue: { 'Protocol fees': methodologyMap['communityv3'].Revenue },
  ProtocolRevenue: { 'Protocol fees': methodologyMap['communityv3'].ProtocolRevenue },
  SupplySideRevenue: { 'LP fees': methodologyMap['communityv3'].SupplySideRevenue },
}

// Keep the first RH deployment's history and residual activity after the den15 migration.
// Factories: https://hybra-foundation.gitbook.io/hybra-foundation/security/contracts
protocols['hybra-v3'].breakdownMethodology = {
  Fees: { 'Token Swap Fees': methodologyMap['hybra-v3'].Fees },
  UserFees: { 'Trading fees': methodologyMap['hybra-v3'].UserFees },
  Revenue: { 'Protocol fees': methodologyMap['hybra-v3'].Revenue },
  ProtocolRevenue: { 'Protocol fees': methodologyMap['hybra-v3'].ProtocolRevenue },
  SupplySideRevenue: { 'LP fees': methodologyMap['hybra-v3'].SupplySideRevenue },
}
protocols['hybra-v3'].adapter[CHAIN.ROBINHOOD].fetch = async (options: FetchOptions) => {
  const config = configs['hybra-v3'][CHAIN.ROBINHOOD]
  const toBlock = await options.getToBlock()
  const result = Object.fromEntries(['dailyVolume', 'dailyFees', 'dailyUserFees', 'dailyRevenue', 'dailyProtocolRevenue', 'dailySupplySideRevenue'].map(key => [key, options.createBalances()]))
  if (toBlock < 56695388) return result
  const legacyPools = await options.getLogs({
    target: '0x670cF0c5A3db84Ce518af3d0c8A4B478CDA4a36c', fromBlock: 56695388, toBlock,
    eventAbi: 'event PoolCreated(address indexed token0, address indexed token1, uint24 indexed fee, int24 tickSpacing, address pool)',
    cacheInCloud: true,
  })
  const deployments = []
  if (legacyPools.length) deployments.push({ ...config, factory: undefined, pools: legacyPools.map(log => log.pool) })
  if (toBlock >= 58245132) deployments.push(config)
  for (const deployment of deployments) {
    const values = await getUniV3LogAdapter(deployment)(options)
    for (const key of Object.keys(result)) if (values[key]) result[key].add(values[key])
  }
  return result
}

protocols['somnex-v3'].breakdownMethodology = {
  Fees: { 'Token Swap Fees': methodologyMap['somnex-v3'].Fees },
}
protocols['somnex-v3'].adapter[CHAIN.SOMNIA].fetch = async (options: FetchOptions) => {
  const config = configs['somnex-v3'][CHAIN.SOMNIA]
  const poolLogs = await options.getLogs({
    target: config.factory, fromBlock: 87495886, toBlock: await options.getToBlock(), // block of the first PoolCreated
    eventAbi: 'event PoolCreated(address indexed token0, address indexed token1, uint24 indexed fee, int24 tickSpacing, address pool)',
    cacheInCloud: true,
  })
  return getUniV3LogAdapter({ ...config, factory: undefined, pools: poolLogs.map(log => log.pool) })({ ...options, getLogs: getLogsSplitAtCap(options) })
}

protocols['kalos-dex'].breakdownMethodology = {
  Fees: { 'Token Swap Fees': 'Swap fees paid by traders in Kalos DEX pools (fee tier 0.01%, 0.05%, 0.3% or 1%).' },
  UserFees: { 'Trading fees': 'Swap fees paid by traders in Kalos DEX pools (fee tier 0.01%, 0.05%, 0.3% or 1%).' },
  Revenue: { 'Protocol fees': 'The protocol share of swap fees (slot0().feeProtocol per pool), collected to the Kalos revenue splitter.' },
  ProtocolRevenue: { 'Protocol fees': 'The protocol share of swap fees (slot0().feeProtocol per pool), collected to the Kalos revenue splitter.' },
  SupplySideRevenue: { 'LP fees': 'The part of swap fees earned by liquidity providers.' },
}

protocols['stockiumswap'].breakdownMethodology = {
  Fees: { 'Token Swap Fees': 'Swap fees paid by traders in StockiumSwap pools, at the pool fee tier (0.01% to 7%).' },
  UserFees: { 'Trading fees': 'Swap fees paid by traders in StockiumSwap pools, at the pool fee tier (0.01% to 7%).' },
  Revenue: { 'Protocol fees': 'The protocol share of swap fees (slot0().feeProtocol per pool), collectable by the factory owner.' },
  ProtocolRevenue: { 'Protocol fees': 'The protocol share of swap fees (slot0().feeProtocol per pool), collectable by the factory owner.' },
  SupplySideRevenue: { 'LP fees': 'The part of swap fees earned by liquidity providers.' },
}

protocols['owlswap'].breakdownMethodology = {
  Fees: { 'Token Swap Fees': 'Swap fees paid by traders in OwlSwap V3 pools, at the pool fee tier (0.01% to 1%).' },
  UserFees: { 'Trading fees': 'Swap fees paid by traders in OwlSwap V3 pools, at the pool fee tier (0.01% to 1%).' },
  Revenue: { 'Protocol fees': 'The protocol share of swap fees (slot0().feeProtocol per pool), collected to the OwlSwap fee collector.' },
  ProtocolRevenue: { 'Protocol fees': 'The protocol share of swap fees (slot0().feeProtocol per pool), collected to the OwlSwap fee collector.' },
  SupplySideRevenue: { 'LP fees': 'The part of swap fees earned by liquidity providers.' },
}

protocols['enosys'].breakdownMethodology = {
  Fees: { 'Token Swap Fees': 'Swap fees paid by traders in Enosys V3 pools, at the pool fee tier.' },
  UserFees: { 'Trading fees': 'Swap fees paid by traders in Enosys V3 pools, at the pool fee tier.' },
  Revenue: { 'Protocol fees': 'The protocol share of swap fees (slot0().feeProtocol per pool), collectable by the factory owner.' },
  ProtocolRevenue: { 'Protocol fees': 'The protocol share of swap fees (slot0().feeProtocol per pool), collectable by the factory owner.' },
  SupplySideRevenue: { 'LP fees': 'The part of swap fees earned by liquidity providers.' },
}

protocols['agni-fi'].breakdownMethodology = {
  Fees: { 'Token Swap Fees': "Swap fees paid by traders on Agni pools, at each pool's fee tier." },
  UserFees: { 'Trading fees': "Swap fees paid by traders on Agni pools, at each pool's fee tier." },
  Revenue: { 'Protocol fees': "The protocol's 32-34% share of each swap fee (33% on 0.01% pools, 34% on 0.05%, 32% on 0.25%)." },
  ProtocolRevenue: { 'Protocol fees': "The protocol's 32-34% share of each swap fee, collectable by Agni's factory owner wallet." },
  SupplySideRevenue: { 'LP fees': 'The remaining 66-68% of each swap fee, earned by liquidity providers.' },
}

protocols['doma-dex-v3'].breakdownMethodology = {
  Fees: { 'Token Swap Fees': "Swap fees paid by traders in Doma DEX pools, at the pool fee tier." },
  UserFees: { 'Trading fees': "Swap fees paid by traders in Doma DEX pools, at the pool fee tier." },
  Revenue: { 'Protocol fees': 'The protocol share of swap fees (slot0().feeProtocol per pool), collectable by the factory owner.' },
  ProtocolRevenue: { 'Protocol fees': 'The protocol share of swap fees (slot0().feeProtocol per pool), collectable by the factory owner.' },
  SupplySideRevenue: { 'LP fees': 'The part of swap fees earned by liquidity providers.' },
}

protocols['etcswap-v3'].breakdownMethodology = {
  Fees: { 'Token Swap Fees': "Swap fees paid by traders in ETCswap V3 pools, at the pool fee tier." },
  UserFees: { 'Trading fees': "Swap fees paid by traders in ETCswap V3 pools, at the pool fee tier." },
  Revenue: { 'Protocol fees': '25% of swap fees, set as the protocol share on every pool at creation.' },
  ProtocolRevenue: { 'Protocol fees': '25% of swap fees, collected by the ETCswap factory owner.' },
  SupplySideRevenue: { 'LP fees': '75% of swap fees, earned by liquidity providers.' },
}
protocols['etcswap-v3'].skipBreakdownValidation = false

protocols['sonevibe-v3'].breakdownMethodology = {
  Fees: { 'Token Swap Fees': methodologyMap['sonevibe-v3'].Fees },
  UserFees: { 'Trading fees': methodologyMap['sonevibe-v3'].UserFees },
  Revenue: { 'Protocol fees': methodologyMap['sonevibe-v3'].Revenue },
  ProtocolRevenue: { 'Protocol fees': methodologyMap['sonevibe-v3'].ProtocolRevenue },
  SupplySideRevenue: { 'LP fees': methodologyMap['sonevibe-v3'].SupplySideRevenue },
}
protocols['sonevibe-v3'].skipBreakdownValidation = false

protocols['tradegpt'].breakdownMethodology = {
  Fees: { 'Token Swap Fees': "Swap fees paid by traders in Zia pools, at the pool fee tier." },
  UserFees: { 'Trading fees': "Swap fees paid by traders in Zia pools, at the pool fee tier." },
  Revenue: { 'Protocol fees': 'The protocol share of swap fees (slot0().feeProtocol per pool), collectable by the factory owner.' },
  ProtocolRevenue: { 'Protocol fees': 'The protocol share of swap fees (slot0().feeProtocol per pool), collectable by the factory owner.' },
  SupplySideRevenue: { 'LP fees': 'The part of swap fees earned by liquidity providers.' },
}

protocols['fluxion-network'].breakdownMethodology = {
  Fees: { 'Token Swap Fees': 'Swap fees paid by traders in Fluxion pools, at the pool fee tier, excluding swaps by the listed wash and incentive-farming wallets.' },
  UserFees: { 'Trading fees': 'Swap fees paid by traders in Fluxion pools, at the pool fee tier, excluding swaps by the listed wash and incentive-farming wallets.' },
  Revenue: { 'Protocol fees': 'The protocol share of swap fees (slot0().feeProtocol per pool), collectable by the factory owner, excluding swaps by the listed wash and incentive-farming wallets.' },
  ProtocolRevenue: { 'Protocol fees': 'The protocol share of swap fees (slot0().feeProtocol per pool), collectable by the factory owner, excluding swaps by the listed wash and incentive-farming wallets.' },
  SupplySideRevenue: { 'LP fees': 'The part of swap fees earned by liquidity providers, excluding swaps by the listed wash and incentive-farming wallets.' },
}

protocols['theorem'].breakdownMethodology = {
  Fees: { 'Token Swap Fees': 'Swap fees paid by traders in Theorem pools, measured from the community fee each pool sets aside per swap.' },
  UserFees: { 'Trading fees': 'Swap fees paid by traders in Theorem pools.' },
  Revenue: { 'Protocol fees': 'The part of the community fee (3% of swap fees) the community vault keeps for Theorem, currently none.' },
  ProtocolRevenue: { 'Protocol fees': 'The part of the community fee (3% of swap fees) the community vault keeps for Theorem, currently none.' },
  SupplySideRevenue: {
    'LP fees': 'The 97% of swap fees earned by liquidity providers.',
    'Algebra fees': 'The part of the community fee (3% of swap fees) the community vault pays to Algebra, currently all of it.',
  },
}
protocols['theorem'].skipBreakdownValidation = false

protocols['blotswap-v3'].breakdownMethodology = {
  Fees: { 'Token Swap Fees': methodologyMap['blotswap-v3'].Fees },
  UserFees: { 'Trading fees': methodologyMap['blotswap-v3'].UserFees },
  Revenue: { 'Protocol fees': methodologyMap['blotswap-v3'].Revenue },
  ProtocolRevenue: { 'Protocol fees': methodologyMap['blotswap-v3'].ProtocolRevenue },
  SupplySideRevenue: { 'LP fees': methodologyMap['blotswap-v3'].SupplySideRevenue },
}
protocols['blotswap-v3'].skipBreakdownValidation = false

export const { protocolList, getAdapter } = createFactoryExports(protocols)
export const fees = createFactoryExports(feesProtocols)
