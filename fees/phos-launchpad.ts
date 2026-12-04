import { Balances, ChainApi } from "@defillama/sdk";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { addOneToken } from "../helpers/prices";

// Launched tokens trade on Phos Swap V2 pairs, which charge their PoolFeesSet bps inside swap() on top of the 0.3% LP fee.
// Fees only: there is no bonding curve. Volume and the LP fee are in dexs/phos-swap.
const FACTORY = '0xde4e7629Dc3eb7517774866D9ced192F26AF4Da6'
const POOL_FEES_FROM_BLOCK = 50989835 // 2026-10-12 factory upgrade
const poolFeesSetEvent = 'event PoolFeesSet(address indexed pair, address indexed token, address creator, uint8 kind, uint16 creatorTokenBps, uint16 protocolTokenBps, uint16 burnBps, uint16 creatorXpBps, uint16 protocolXpBps)'
const swapEvent = 'event Swap(address indexed sender, uint amount0In, uint amount1In, uint amount0Out, uint amount1Out, address indexed to)'

const LABELS = {
  POOL_FEES: 'Launch Pool Fees',
  TO_PROTOCOL: 'Launch Pool Fees To Protocol',
  TO_CREATORS: 'Launch Pool Fees To Creators',
  BURNED: 'Launch Pool Fees Burned',
}

async function fetch({ createBalances, getLogs, chain }: FetchOptions) {
  const dailyFees = createBalances()
  const dailyRevenue = createBalances()
  const dailySupplySideRevenue = createBalances()

  const poolFeesLogs = await getLogs({ target: FACTORY, eventAbi: poolFeesSetEvent, fromBlock: POOL_FEES_FROM_BLOCK, cacheInCloud: true })
  const poolFees: Record<string, any> = {}
  for (const log of poolFeesLogs) poolFees[log.pair.toLowerCase()] = log

  const swapLogs = (await getLogs({ noTarget: true, eventAbi: swapEvent, onlyArgs: false }))
    .filter(log => poolFees[log.address.toLowerCase()])
  const pairs = [...new Set(swapLogs.map(log => log.address.toLowerCase()))]
  // the Xphere RPC serves recent state only, so the (immutable) pair tokens are read at the latest block
  const latestApi = new ChainApi({ chain })
  const token0s = await latestApi.multiCall({ abi: 'address:token0', calls: pairs })
  const token1s = await latestApi.multiCall({ abi: 'address:token1', calls: pairs })
  const pairTokens: Record<string, string[]> = {}
  pairs.forEach((pair, i) => { pairTokens[pair] = [token0s[i], token1s[i]] })

  // valued at the swap's own price: each share's bps of the XP or XEF side
  for (const { address, args } of swapLogs) {
    const pair = address.toLowerCase()
    const [token0, token1] = pairTokens[pair]
    const { creatorTokenBps, protocolTokenBps, burnBps, creatorXpBps, protocolXpBps } = poolFees[pair]
    const shares: [Balances, bigint, string][] = [
      [dailyFees, creatorTokenBps + protocolTokenBps + burnBps + creatorXpBps + protocolXpBps, LABELS.POOL_FEES],
      [dailyRevenue, protocolTokenBps + protocolXpBps, LABELS.TO_PROTOCOL],
      [dailySupplySideRevenue, creatorTokenBps + creatorXpBps, LABELS.TO_CREATORS],
      [dailySupplySideRevenue, burnBps, LABELS.BURNED],
    ]
    const amount0 = BigInt(args.amount0In) + BigInt(args.amount0Out)
    const amount1 = BigInt(args.amount1In) + BigInt(args.amount1Out)
    for (const [balances, bps, label] of shares)
      addOneToken({ chain, balances, token0, token1, amount0: amount0 * BigInt(bps) / 10000n, amount1: amount1 * BigInt(bps) / 10000n, label })
  }

  return { dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue.clone(), dailySupplySideRevenue }
}

const methodology = {
  Fees: 'Pool fees on every swap in pools created by the Phos launchpad, charged on top of the 0.3% Phos Swap LP fee: currently 0.8% of the launched-token side and 0.2% of the XP or XEF side.',
  Revenue: "Phos' share of the launch pool fees (currently 0.25% of the launched-token side and 0.1% of the XP or XEF side), sent to the Phos protocol wallet.",
  ProtocolRevenue: "Phos' share of the launch pool fees (currently 0.25% of the launched-token side and 0.1% of the XP or XEF side), sent to the Phos protocol wallet.",
  SupplySideRevenue: "Launch pool fees paid to token creators (currently 0.25% of the launched-token side and 0.1% of the XP or XEF side), and the launched-token share that is burned (currently 0.3%).",
}

const breakdownMethodology = {
  Fees: {
    [LABELS.POOL_FEES]: 'Pool fees on launch pools: a share of the launched-token side (currently 0.8%) and of the XP or XEF side (currently 0.2%) of each swap.',
  },
  Revenue: {
    [LABELS.TO_PROTOCOL]: 'Phos protocol wallet share of the launch pool fees (currently 0.25% of the launched-token side and 0.1% of the XP or XEF side).',
  },
  ProtocolRevenue: {
    [LABELS.TO_PROTOCOL]: 'Phos protocol wallet share of the launch pool fees (currently 0.25% of the launched-token side and 0.1% of the XP or XEF side).',
  },
  SupplySideRevenue: {
    [LABELS.TO_CREATORS]: 'Token creator share of the launch pool fees (currently 0.25% of the launched-token side and 0.1% of the XP or XEF side).',
    [LABELS.BURNED]: 'Launch pool fee taken in the launched token and burned (currently 0.3% of the launched-token side).',
  },
}

const adapter: SimpleAdapter = {
  version: 2,
  //pullHourly: true,
  fetch,
  chains: [CHAIN.XP],
  start: '2026-10-13',
  methodology,
  breakdownMethodology,
}

export default adapter
