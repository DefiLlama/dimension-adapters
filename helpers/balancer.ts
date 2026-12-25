import { BaseAdapter, FetchOptions, FetchV2, IJSON, SimpleAdapter } from "../adapters/types";
import { createFactoryExports } from "../factory/registry";
import { CHAIN } from "./chains";
import { addOneToken } from "./prices";
import * as sdk from '@defillama/sdk'
import { METRIC } from "./metrics";

const event_pools_balance_change = "event PoolBalanceChanged(bytes32 indexed poolId,address indexed liquidityProvider,address[] tokens,int256[] deltas,uint256[] protocolFeeAmounts)"
const event_flash_bot = "event FlashLoan(address indexed recipient,address indexed token,uint256 amount,uint256 feeAmount)"
const event_swap = "event Swap(bytes32 indexed poolId,address indexed tokenIn,address indexed tokenOut,uint256 amountIn,uint256 amountOut)"

const abis = {
  getPool: "function getPool(bytes32 poolId) view returns (address, uint8)",
  getSwapFeePercentage: "uint256:getSwapFeePercentage"
}

const EXPLOIT_SWAPS = [
  { chain: CHAIN.ETHEREUM, poolId: '0x9c6d47ff73e0f5e51be5fd53236e3f595c5793f200020000000000000000042c', fromBlock: 26649887, toBlock: 26649909, reason: '2026-12-17 batchSwap loops by 0x343de4fe reporting more cbETH than its supply, no tokens moved' },
  { chain: CHAIN.POLYGON, poolId: '0xaf5e0b5425de1f5a630a8cb5aa9d97b8141c908d000200000000000000000366', fromBlock: 99177034, toBlock: 99185920, reason: '2026-12-17 batchSwap loops by 0x343de4fe reporting more WMATIC than its supply, no tokens moved' },
  { chain: CHAIN.POLYGON, poolId: '0xc17636e36398602dd37bb5d1b3a9008c7629005f0002000000000000000004c4', fromBlock: 99177034, toBlock: 99185920, reason: '2026-12-17 batchSwap loops by 0x343de4fe reporting more WMATIC than its supply, no tokens moved' },
  { chain: CHAIN.OPTIMISM, poolId: '0x73a7fe27fe9545d53924e529acf11f3073841b9e000000000000000000000133', fromBlock: 161147831, toBlock: 161147831, reason: '2026-12-21 batchSwap loops by 0xa954a54c reporting hundreds of WETH on a dust pool, no net tokens moved' },
  { chain: CHAIN.OPTIMISM, poolId: '0x5f8893506ddc4c271837187d14a9c87964a074dc000000000000000000000106', fromBlock: 161147899, toBlock: 161147899, reason: '2026-12-21 batchSwap loops by 0xa954a54c reporting hundreds of sfrxETH and rETH on a dust pool, no net tokens moved' },
  { chain: CHAIN.OPTIMISM, poolId: '0x62cf35db540152e94936de63efc90d880d4e241b0000000000000000000000ef', fromBlock: 161143262, toBlock: 161143262, reason: '2026-12-21 batchSwap loops by 0x44ab518e reporting $12.0k of swaps, only dust moved' },
  { chain: CHAIN.OPTIMISM, poolId: '0x62cf35db540152e94936de63efc90d880d4e241b0000000000000000000000ef', fromBlock: 161143410, toBlock: 161143410, reason: '2026-12-21 batchSwap loops by 0xa954a54c reporting $12.0k of swaps, only dust moved' },
  { chain: CHAIN.OPTIMISM, poolId: '0x10d89732c7e3c5b548e766805b40bc0ecdca4499000000000000000000000132', fromBlock: 161147626, toBlock: 161147626, reason: '2026-12-21 batchSwap loops by 0x8378337a reporting $20.8k of swaps, only dust moved' },
  { chain: CHAIN.OPTIMISM, poolId: '0x5f8893506ddc4c271837187d14a9c87964a074dc000000000000000000000106', fromBlock: 161147701, toBlock: 161147701, reason: '2026-12-21 batchSwap loops by 0x8378337a reporting $3.1k of swaps, only dust moved' },
  { chain: CHAIN.OPTIMISM, poolId: '0xc4ee406970047a70aed14621d97b3b460a7dea0b00000000000000000000010b', fromBlock: 161147721, toBlock: 161147721, reason: '2026-12-21 batchSwap loops by 0x8378337a reporting $6.7k of swaps, only dust moved' },
  { chain: CHAIN.OPTIMISM, poolId: '0x250a1381f79593b96b462fb0d575c75795f8033200000000000000000000012f', fromBlock: 161149307, toBlock: 161149307, reason: '2026-12-21 batchSwap loops by 0x8378337a reporting $1.3k of swaps, only dust moved' },
  { chain: CHAIN.OPTIMISM, poolId: '0x73a7fe27fe9545d53924e529acf11f3073841b9e000000000000000000000133', fromBlock: 161149308, toBlock: 161149308, reason: '2026-12-21 batchSwap loops by 0x8378337a reporting $2.8k of swaps, only dust moved' },
  { chain: CHAIN.ETHEREUM, poolId: '0x5aee1e99fe86960377de9f88689616916d5dcabe000000000000000000000467', fromBlock: 26681777, toBlock: 26681777, reason: '2026-12-21 batchSwap loops by 0xa954a54c reporting hundreds of sfrxETH and rETH on dust balances, no net tokens moved' },
  { chain: CHAIN.ARBITRUM, poolId: '0x2d6ced12420a9af5a83765a8c48be2afcd1a8feb000000000000000000000500', fromBlock: 535474972, toBlock: 535474972, reason: '2026-12-21 batchSwap loops by 0xb371659b reporting $128.6k of swaps, only dust moved' },
  { chain: CHAIN.ARBITRUM, poolId: '0x4a2f6ae7f3e5d715689530873ec35593dc28951b000000000000000000000481', fromBlock: 535479984, toBlock: 535479984, reason: '2026-12-21 batchSwap loops by 0x00000073 reporting $126.6k of swaps, only dust moved' },
  { chain: CHAIN.ARBITRUM, poolId: '0x0c8972437a38b389ec83d1e666b69b8a4fcf8bfd00000000000000000000049e', fromBlock: 535491709, toBlock: 535491709, reason: '2026-12-21 batchSwap loops by 0x00000073 reporting $574 of swap fees, only dust moved' },
  { chain: CHAIN.AVAX, poolId: '0x121b0dfc48444c4d10cadded9885d90e7453e878000000000000000000000035', fromBlock: 103741502, toBlock: 103741502, reason: '2026-12-21 batchSwap loops by 0x44ab518e reporting $6.5k of swaps, only dust moved' },
  { chain: CHAIN.AVAX, poolId: '0x9fa6ab3d78984a69e712730a2227f20bcc8b5ad900000000000000000000001f', fromBlock: 103741583, toBlock: 103741583, reason: '2026-12-21 batchSwap loops by 0xa954a54c reporting $12.0k of swaps, only dust moved' },
  { chain: CHAIN.AVAX, poolId: '0xc13546b97b9b1b15372368dc06529d7191081f5b00000000000000000000001d', fromBlock: 103750742, toBlock: 103750742, reason: '2026-12-21 batchSwap loops by 0xa954a54c reporting $15.3k of swaps, only dust moved' },
]

export const isExploitSwap = (chain: string, log: any) => EXPLOIT_SWAPS.some(({ chain: exploitChain, poolId, fromBlock, toBlock }) =>
  exploitChain === chain && poolId === log.args.poolId.toLowerCase() && log.blockNumber >= fromBlock && log.blockNumber <= toBlock)

export async function getFees(vault: string, { createBalances, api, getLogs, }: FetchOptions) {
  const dailyFees = createBalances()
  const dailyVolume = createBalances()

  const logs_swap = (await getLogs({ target: vault, eventAbi: event_swap, onlyArgs: false }))
    .filter((log: any) => !isExploitSwap(api.chain, log))
    .map((log: any) => log.args)
  const logs_balance = await getLogs({ target: vault, eventAbi: event_pools_balance_change, })
  const logs_flash_bot = await getLogs({ target: vault, eventAbi: event_flash_bot, })
  logs_balance.forEach((log: any) => dailyFees.add(log.tokens, log.protocolFeeAmounts, METRIC.PROTOCOL_FEES))
  logs_flash_bot.forEach((log: any) => dailyFees.add(log.token, log.feeAmount, METRIC.FLASHLOAN_FEES))
  const poolIds = [...new Set(logs_swap.map((a: any) => a.poolId))]
  const pools = (await api.multiCall({ abi: abis.getPool, calls: poolIds, target: vault })).map(i => i[0])
  const swapFees = await api.multiCall({ abi: abis.getSwapFeePercentage, calls: pools, permitFailure: true })
  logs_swap.forEach((log: any) => {
    const index = poolIds.indexOf(log.poolId)
    if (index === -1) return;
    const fee = swapFees[index] ? swapFees[index] / 1e18 : 0
    dailyFees.add(log.tokenOut, Number(log.amountOut) * fee, METRIC.SWAP_FEES)
    addOneToken({ chain: api.chain, balances: dailyVolume, token0: log.tokenIn, token1: log.tokenOut, amount0: log.amountIn, amount1: log.amountOut })
  })

  return { dailyFees, dailyVolume }
}

export function getFeesExport(vault: string, { revenueRatio = 0, protocolRevenueRatio, holderRevenueRatio, }: { revenueRatio?: number, protocolRevenueRatio?: number, holderRevenueRatio?: number } = {}) {
  return (async (options) => {
    const { dailyFees, dailyVolume } = await getFees(vault, options)
    const { createBalances } = options
    const response: any = { dailyFees, dailyVolume, }

    if (revenueRatio) {
      const dailyRevenue = createBalances()
      const dailySupplySideRevenue = createBalances()
      dailyRevenue.addBalances(dailyFees, METRIC.PROTOCOL_FEES)
      dailySupplySideRevenue.addBalances(dailyFees, METRIC.LP_FEES)
      dailyRevenue.resizeBy(revenueRatio)
      dailySupplySideRevenue.resizeBy(1 - revenueRatio)
      response.dailyRevenue = dailyRevenue
      response.dailySupplySideRevenue = dailySupplySideRevenue
    }
    if (protocolRevenueRatio) {
      response.dailyProtocolRevenue = response.dailyFees.clone(protocolRevenueRatio, METRIC.PROTOCOL_FEES)
    }
    if (holderRevenueRatio) {
      response.dailyHoldersRevenue = response.dailyFees.clone(holderRevenueRatio, METRIC.PROTOCOL_FEES)
    }
    return response
  }) as FetchV2
}


export function getGraphExport(graphEndpoint: string, { revenueRatio = 0 }: { revenueRatio?: number } = {}) {
  return (async ({ getEndBlock, getStartBlock, createBalances, }: FetchOptions) => {
    const { dailyFees, dailyVolume, } = await getDataGraph()
    const response: any = { dailyFees, dailyVolume, }

    if (revenueRatio) {
      const dailyRevenue = dailyFees.clone(revenueRatio, METRIC.PROTOCOL_FEES)
      const dailySupplySideRevenue = dailyFees.clone(1 - revenueRatio, METRIC.LP_FEES)
      response.dailyRevenue = dailyRevenue
      response.dailySupplySideRevenue = dailySupplySideRevenue
    }
    return response

    async function getDataGraph() {
      const blockNow = await getEndBlock()
      const blockYesterday = await getStartBlock()
      const graphQuery = `{
        today: balancers(block: { number: ${blockNow} }) {
          totalSwapFee   totalSwapVolume
        }
        yesterday: balancers(block: { number: ${blockYesterday} }) {
          totalSwapFee   totalSwapVolume
        }
      }`
      const graphRes = await sdk.graph.request(graphEndpoint, graphQuery)
      const dailyFees = createBalances()
      const dailyVolume = createBalances()
      graphRes.today.forEach((today: any, i: number) => {
        const yesterday = graphRes.yesterday[i]
        dailyFees.addUSDValue(+today.totalSwapFee - yesterday.totalSwapFee)
        dailyVolume.addUSDValue(today.totalSwapVolume - yesterday.totalSwapVolume)
      })
      return { dailyFees, dailyVolume, }
    }
  }) as FetchV2
}

type BalancerFeesChainConfig = {
  vault: string;
  start: string;
  deadFrom?: string;
  revenueRatio?: number;
  protocolRevenueRatio?: number;
  holderRevenueRatio?: number;
}

function hasRevenueRatio(config: BalancerFeesChainConfig) {
  return (
    config.revenueRatio != null ||
    config.protocolRevenueRatio != null ||
    config.holderRevenueRatio != null
  )
}

function balancerFeesExports(config: IJSON<BalancerFeesChainConfig>, overrides?: Partial<SimpleAdapter>) {
  const exportObject: BaseAdapter = {}
  const anyChainHasRevenueRatio = Object.values(config).some(hasRevenueRatio)
  Object.entries(config).map(([chain, chainConfig]) => {
    exportObject[chain] = {
      fetch: getFeesExport(chainConfig.vault, {
        revenueRatio: chainConfig.revenueRatio,
        protocolRevenueRatio: chainConfig.protocolRevenueRatio,
        holderRevenueRatio: chainConfig.holderRevenueRatio,
      }),
      start: chainConfig.start,
      deadFrom: chainConfig.deadFrom,
    }
  })
  return {
    version: 2,
    adapter: exportObject,
    pullHourly: true,
    ...(anyChainHasRevenueRatio ? {} : { skipBreakdownValidation: true }),
    ...overrides,
  } as SimpleAdapter
}

const balancerEntries: Record<string, any> = {
  // Fee adapters
  "beethoven-x": {
    [CHAIN.OPTIMISM]: { vault: '0xba12222222228d8ba445958a75a0704d566bf2c8', revenueRatio: 0.25, start: '2023-01-01' },
    [CHAIN.FANTOM]: { vault: '0x20dd72ed959b6147912c2e529f0a0c651c33c9ce', revenueRatio: 0.25, start: '2023-01-01' },
    [CHAIN.SONIC]: { vault: '0xba12222222228d8ba445958a75a0704d566bf2c8', revenueRatio: 0.25, start: '2024-12-14' },
  },
  sobal: {
    chainConfig: {
      [CHAIN.NEON]: { vault: '0x7122e35ceC2eED4A989D9b0A71998534A203972C', start: '2023-07-17' },
      [CHAIN.BASE]: { vault: '0x7122e35ceC2eED4A989D9b0A71998534A203972C', start: '2023-08-01' },
    },
    methodology: {
      UserFees: "Trading fees paid by users, ranging from 0.0001% to 10%",
      Fees: "All trading fees collected (doesn't include withdrawal and flash loan fees)",
      Revenue: "Protocol revenue from all fees collected",
      ProtocolRevenue: "Currently no protocol swap fee in place",
      SupplySideRevenue: "A small percentage of the trade paid by traders to pool LPs, set by the pool creator or managed by protocol.",
    },
  },
  // Dex adapters
  ducata: {
    [CHAIN.ARBITRUM]: { vault: '0x25898DEe0634106C2FcBB51B3DB5b14aA1c238a4' },
  },
  embr: {
    [CHAIN.AVAX]: { vault: '0xad68ea482860cd7077a5d0684313dd3a9bc70fbb' },
  },
  "gaming-dex": {
    defiverse: { vault: '0x2FA699664752B34E90A414A42D62D7A8b2702B85', deadFrom: '2025-10-04' },
    [CHAIN.OAS]: { vault: '0xfb6f8FEdE0Cb63674Ab964affB93D65a4a7D55eA' },
  },
  phux: {
    [CHAIN.PULSECHAIN]: { vault: '0x7F51AC3df6A034273FB09BB29e383FCF655e473c' },
  },
  "polaris-fi": {
    [CHAIN.AURORA]: { vault: '0x6985436a0E5247A3E1dc29cdA9e1D89C5b59e26b' },
    [CHAIN.TELOS]: { vault: '0x9Ced3B4E4DC978265484d1F1f569010E13f911c9' },
  },
  tanukix: {
    [CHAIN.TAIKO]: { vault: '0x3251e99cEf4b9bA03a6434B767aa5Ad11ca6cc31' },
  },
  // migrated off deleted/dying subgraphs to on-chain vault logs; vaults from DefiLlama-Adapters projects/symmetric
  symmetric: {
    [CHAIN.XDAI]: { vault: '0x901E0dC02f64C42F73F0Bdbf3ef21aFc96CF50be', start: '2022-06-15' },
    [CHAIN.CELO]: { vault: '0xE9265892B5c56264d60e26451862B576814185C9', start: '2022-06-07' },
    [CHAIN.TELOS]: { vault: '0xbccc4b4c6530F82FE309c5E845E50b5E9C89f2AD', start: '2023-11-14' },
  },
  aequinox: {
    [CHAIN.BSC]: { vault: '0xee1c8dbfbf958484c6a4571f5fb7b99b74a54aa7' },
  },
  chimpexchange: {
    [CHAIN.LINEA]: { vault: '0x286381aEdd20e51f642fE4A200B5CB2Fe3729695' },
  },
  darkness: {
    [CHAIN.CRONOS]: { vault: '0x92631e0e84ff01853ef1bb88fc9c9f7d1e1af1ca' },
  },
  "hadouken-amm": {
    [CHAIN.GODWOKEN_V1]: { vault: '0x4f8bdf24826ebcf649658147756115ee867b7d63' },
  },
  "klex-finance": {
    [CHAIN.KLAYTN]: { vault: '0xb519Cf56C63F013B0320E89e1004A8DE8139dA27' },
  },
  koyo: {
    [CHAIN.BOBA]: { vault: '0x2a4409cc7d2ae7ca1e3d915337d1b6ba2350d6a3', start: '2022-06-13' },
  },
  mondrain: {
    [CHAIN.ABSTRACT]: { vault: '0x48cD08ad2065e0cD2dcD56434e393D55A59a4F64' },
  },
  "wavelength-dao": {
    [CHAIN.VELAS]: { vault: '0xa4a48dfcae6490afe9c779bf0f324b48683e488c', revenueRatio: 0.4, holderRevenueRatio: 0.3, protocolRevenueRatio: 0.1, start: '2022-10-20', deadFrom: '2024-06-25' },
  },
  'berachain-hub': {
    [CHAIN.BERACHAIN]: { vault: '0x4Be03f781C497A489E3cB0287833452cA9B9E80B', revenueRatio: 0.5, start: '2025-12-01' },
  },
  'burrbear': {
    [CHAIN.BERACHAIN]: { vault: '0xBE09E71BDc7b8a50A05F7291920590505e3C7744', revenueRatio: 0.5, start: '2025-12-01' },
  }
}

const protocols = {} as any;
Object.entries(balancerEntries).forEach(([protocolName, entry]: [string, any]) => {
  if (entry.chainConfig) {
    const { chainConfig, ...overrides } = entry
    protocols[protocolName] = balancerFeesExports(chainConfig, overrides)
  } else {
    protocols[protocolName] = balancerFeesExports(entry)
  }
})

export const { protocolList, getAdapter } = createFactoryExports(protocols);