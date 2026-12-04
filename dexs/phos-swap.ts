import { Balances } from "@defillama/sdk";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { addOneToken } from "../helpers/prices";
import { getUniV2LogAdapter } from "../helpers/uniswap";

// factory from DefiLlama-Adapters registries/uniswapV2.js
const FACTORY = '0xde4e7629Dc3eb7517774866D9ced192F26AF4Da6'
const POOL_FEES_FROM_BLOCK = 50989835 // 2026-10-12 factory upgrade
const poolFeesSetEvent = 'event PoolFeesSet(address indexed pair, address indexed token, address creator, uint8 kind, uint16 creatorTokenBps, uint16 protocolTokenBps, uint16 burnBps, uint16 creatorXpBps, uint16 protocolXpBps)'
const swapEvent = 'event Swap(address indexed sender, uint amount0In, uint amount1In, uint amount0Out, uint amount1Out, address indexed to)'

const LABELS = {
  SWAP_FEES: 'Token Swap Fees',
  LP_FEES: 'Token Swap Fees To LPs',
  POOL_FEES: 'Launch Pool Fees',
  POOL_FEES_TO_PROTOCOL: 'Launch Pool Fees To Protocol',
  POOL_FEES_TO_CREATORS: 'Launch Pool Fees To Creators',
  POOL_FEES_BURNED: 'Launch Pool Fees Burned',
}

// launch pools charge their PoolFeesSet bps inside swap() on top of the 0.3% LP fee, valued at the swap's own price
const addLaunchPoolFees = async ({ dailyVolume, dailyFees: lpFees, filteredPairs, pairObject, fetchOptions }: any) => {
  const { createBalances, getLogs, getToBlock, chain } = fetchOptions as FetchOptions
  const dailyFees = lpFees.clone(1, LABELS.SWAP_FEES)
  const dailySupplySideRevenue = lpFees.clone(1, LABELS.LP_FEES)
  const dailyRevenue = createBalances()

  if (await getToBlock() >= POOL_FEES_FROM_BLOCK) {
    const poolFeesLogs = await getLogs({ target: FACTORY, eventAbi: poolFeesSetEvent, fromBlock: POOL_FEES_FROM_BLOCK, cacheInCloud: true })
    const poolFees: Record<string, any> = {}
    for (const log of poolFeesLogs) poolFees[log.pair.toLowerCase()] = log

    const pairTokens: Record<string, string[]> = {}
    for (const pair of Object.keys(filteredPairs)) pairTokens[pair.toLowerCase()] = pairObject[pair]

    const swapLogs = await getLogs({ noTarget: true, eventAbi: swapEvent, onlyArgs: false })
    for (const { address, args } of swapLogs) {
      const pair = address.toLowerCase()
      if (!poolFees[pair] || !pairTokens[pair]) continue
      const [token0, token1] = pairTokens[pair]
      const { creatorTokenBps, protocolTokenBps, burnBps, creatorXpBps, protocolXpBps } = poolFees[pair]
      const shares: [Balances, bigint, string][] = [
        [dailyFees, creatorTokenBps + protocolTokenBps + burnBps + creatorXpBps + protocolXpBps, LABELS.POOL_FEES],
        [dailyRevenue, protocolTokenBps + protocolXpBps, LABELS.POOL_FEES_TO_PROTOCOL],
        [dailySupplySideRevenue, creatorTokenBps + creatorXpBps, LABELS.POOL_FEES_TO_CREATORS],
        [dailySupplySideRevenue, burnBps, LABELS.POOL_FEES_BURNED],
      ]
      const amount0 = BigInt(args.amount0In) + BigInt(args.amount0Out)
      const amount1 = BigInt(args.amount1In) + BigInt(args.amount1Out)
      for (const [balances, bps, label] of shares)
        addOneToken({ chain, balances, token0, token1, amount0: amount0 * BigInt(bps) / 10000n, amount1: amount1 * BigInt(bps) / 10000n, label })
    }
  }

  return { dailyVolume, dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue.clone(), dailySupplySideRevenue }
}

const fetch = getUniV2LogAdapter({
  factory: FACTORY,
  fees: 0.003,
  // the only public Xphere RPC keeps recent state only and 429s on per-pair getLogs:
  // reserves come from Sync logs, and Sync/Swap logs from one topic scan
  useSyncReserves: true,
  scanLogsByTopic: true,
  noStablePairs: true,
  customLogic: addLaunchPoolFees,
})

const methodology = {
  Volume: 'Swap volume on Phos Swap pairs on Xphere.',
  Fees: 'The 0.3% swap fee on every swap, plus the pool fees on pools created by the Phos launchpad (currently 0.8% of the launched-token side and 0.2% of the XP or XEF side of each swap).',
  Revenue: "Phos' share of the launch pool fees (currently 0.25% of the launched-token side and 0.1% of the XP or XEF side), sent to the Phos protocol wallet. Phos takes no share of the 0.3% swap fee.",
  ProtocolRevenue: "Phos' share of the launch pool fees (currently 0.25% of the launched-token side and 0.1% of the XP or XEF side), sent to the Phos protocol wallet.",
  SupplySideRevenue: 'The 0.3% swap fee kept by liquidity providers, plus the launch pool fees paid to token creators and the share of the launched token that is burned.',
}

const breakdownMethodology = {
  Fees: {
    [LABELS.SWAP_FEES]: 'The 0.3% swap fee paid by traders on every swap.',
    [LABELS.POOL_FEES]: 'Pool fees on pools created by the Phos launchpad: a share of the launched-token side (currently 0.8%) and of the XP or XEF side (currently 0.2%) of each swap.',
  },
  Revenue: {
    [LABELS.POOL_FEES_TO_PROTOCOL]: 'Phos protocol wallet share of the launch pool fees (currently 0.25% of the launched-token side and 0.1% of the XP or XEF side).',
  },
  ProtocolRevenue: {
    [LABELS.POOL_FEES_TO_PROTOCOL]: 'Phos protocol wallet share of the launch pool fees (currently 0.25% of the launched-token side and 0.1% of the XP or XEF side).',
  },
  SupplySideRevenue: {
    [LABELS.LP_FEES]: 'The 0.3% swap fee, kept by liquidity providers.',
    [LABELS.POOL_FEES_TO_CREATORS]: 'Token creator share of the launch pool fees (currently 0.25% of the launched-token side and 0.1% of the XP or XEF side).',
    [LABELS.POOL_FEES_BURNED]: 'Launch pool fee taken in the launched token and burned (currently 0.3% of the launched-token side).',
  },
}

const adapter: SimpleAdapter = {
  version: 2,
  //pullHourly: true,
  fetch,
  chains: [CHAIN.XP],
  start: '2026-09-16',
  methodology,
  breakdownMethodology,
}

export default adapter
