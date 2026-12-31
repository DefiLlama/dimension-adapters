import { FetchOptions, SimpleAdapter } from '../adapters/types'
import { CHAIN } from '../helpers/chains'
import ADDRESSES from '../helpers/coreAssets.json'

// https://explorer.inkonchain.com/address/0x7e038e8ceedab75294f9c41a9f670f4cfcbda704
const CLASSIC_FACTORY = '0x7e038e8ceedab75294f9c41a9f670f4cfcbda704'
// Factory and v4 hook in one contract: https://explorer.inkonchain.com/address/0x1df678dc7b628707ab961ed19c61c1182fb12844
const INSTANT_V2 = '0x1df678dc7b628707ab961ed19c61c1182fb12844'
// https://explorer.inkonchain.com/address/0x882bd944bde7349d9e114da7cdead36039c0a044
const CLASSIC_HOOK = '0x882bd944bde7349d9e114da7cdead36039c0a044'
// Uniswap v4 PoolManager: https://explorer.inkonchain.com/address/0x360e68faccca8ca495c1b759fd9eee466db9fb32
const POOL_MANAGER = '0x360e68faccca8ca495c1b759fd9eee466db9fb32'
const DEPLOYMENT_BLOCK = 64375624
// 20% of base fees go to treasury: InkTideBondingCurve.protocolFeeShareBps and KrakinKInstantV2.sweep
const TREASURY_DIVISOR = 5n

const LABELS = {
  CURVE: 'Classic curve',
  GRADUATED: 'Classic graduated',
  INSTANT: 'Instant V2',
  CREATION: 'Token creation',
}

const EVENTS = {
  launched: 'event TokenLaunched(address indexed token,address indexed curve,address indexed deployer,address pairToken,uint256 launchConfigId,uint256 graduationThreshold)',
  curveBuy: 'event CurveBuy(address indexed buyer,address indexed recipient,uint256 quoteIn,uint256 tokensOut,uint256 fee,uint256 tax)',
  curveSell: 'event CurveSell(address indexed seller,address indexed recipient,uint256 tokensIn,uint256 quoteOut,uint256 fee,uint256 tax)',
  curveSurcharge: 'event SnipeTaxCharged(address indexed recipient,uint256 amount)',
  graduatedPool: 'event PoolRegistered(bytes32 indexed poolId,address memecoin,address quoteToken,address creator)',
  instantPool: 'event Seeded(address indexed token,bytes32 indexed poolId,uint128 liquidity,uint256 deposited,uint256 lockedDust)',
  swap: 'event Swap(bytes32 indexed id,address indexed sender,int128 amount0,int128 amount1,uint160 sqrtPriceX96,uint128 liquidity,int24 tick,uint24 fee)',
  hookFee: 'event HookFeeCollected(bytes32 indexed poolId,address currency,uint256 feeAmount,uint256 taxAmount)',
}

const lower = (address: string) => address.toLowerCase()
const abs = (amount: bigint) => amount < 0n ? -amount : amount
const logIndex = (log: any): number => log.logIndex ?? log.index
const byPosition = (a: any, b: any) => a.blockNumber - b.blockNumber || logIndex(a) - logIndex(b)

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances()
  const dailyFees = options.createBalances()
  const dailyRevenue = options.createBalances()
  const dailySupplySideRevenue = options.createBalances()
  const result = { dailyVolume, dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue, dailySupplySideRevenue }

  const toBlock = await options.getToBlock()
  const fromBlock = Math.max(DEPLOYMENT_BLOCK, await options.getFromBlock())
  if (toBlock < fromBlock) return result

  const getLogs = async (targets: string[], eventAbi: string, extra = {}): Promise<any[]> => targets.length
    ? options.getLogs({ targets, eventAbi, entireLog: true, parseLog: true, fromBlock, toBlock, maxBlockRange: 10000, ...extra })
    : []
  const getAllLogs = (targets: string[], eventAbi: string) => getLogs(targets, eventAbi, { fromBlock: DEPLOYMENT_BLOCK, cacheInCloud: true })

  const addFee = (token: string, total: bigint, treasury: bigint, label: string) => {
    dailyFees.add(token, total, label)
    dailyRevenue.add(token, treasury, label)
    if (total > treasury) dailySupplySideRevenue.add(token, total - treasury, label)
  }

  const launches = await getAllLogs([CLASSIC_FACTORY, INSTANT_V2], EVENTS.launched)
  const quoteByToken = new Map<string, string>()
  const quoteByCurve = new Map<string, string>()
  for (const { address, args } of launches) {
    quoteByToken.set(lower(args.token), lower(args.pairToken))
    if (lower(address) === CLASSIC_FACTORY) quoteByCurve.set(lower(args.curve), lower(args.pairToken))
  }

  const curves = [...quoteByCurve.keys()]
  const curveLogs = [
    ...await getLogs(curves, EVENTS.curveBuy),
    ...await getLogs(curves, EVENTS.curveSell),
    ...await getLogs(curves, EVENTS.curveSurcharge),
  ].sort(byPosition)
  // SnipeTaxCharged is emitted right before its CurveBuy, whose fee already includes it
  const surcharges = new Map<string, bigint>()
  for (const log of curveLogs) {
    const { address, args } = log
    const key = log.transactionHash + lower(address)
    if (args.amount !== undefined) {
      surcharges.set(key, BigInt(args.amount))
      continue
    }
    const quote = quoteByCurve.get(lower(address))!
    const surcharge = surcharges.get(key) ?? 0n
    surcharges.delete(key)
    const fee = BigInt(args.fee), total = fee + BigInt(args.tax)
    dailyVolume.add(quote, args.quoteIn ?? BigInt(args.quoteOut) + total)
    addFee(quote, total, (fee - surcharge) / TREASURY_DIVISOR + surcharge, LABELS.CURVE)
  }

  const pools = new Map<string, { token: string, quote: string, label: string }>()
  for (const { args } of await getAllLogs([CLASSIC_HOOK], EVENTS.graduatedPool))
    pools.set(args.poolId, { token: lower(args.memecoin), quote: lower(args.quoteToken), label: LABELS.GRADUATED })
  for (const { args } of await getAllLogs([INSTANT_V2], EVENTS.instantPool)) {
    const token = lower(args.token)
    pools.set(args.poolId, { token, quote: quoteByToken.get(token)!, label: LABELS.INSTANT })
  }

  const poolIds = [...pools.keys()]
  const poolLogs = await getLogs([CLASSIC_HOOK, INSTANT_V2], EVENTS.hookFee)
  if (poolLogs.length) {
    for (let i = 0; i < poolIds.length; i += 50)
      poolLogs.push(...await getLogs([POOL_MANAGER], EVENTS.swap, { extraTopics: [poolIds.slice(i, i + 50)] }))
  }
  // Swap is emitted before its hook fees, so fees charged in the launched token are valued at that swap's price
  const lastSwap = new Map<string, { quoteAmount: bigint, tokenAmount: bigint, isBuy: boolean }>()
  for (const log of poolLogs.sort(byPosition)) {
    const { args } = log
    const poolId = args.id ?? args.poolId
    const { token, quote, label } = pools.get(poolId)!
    const key = log.transactionHash + poolId
    if (args.id !== undefined) {
      const [quoteAmount, tokenAmount] = (quote < token ? [args.amount0, args.amount1] : [args.amount1, args.amount0]).map(BigInt)
      lastSwap.set(key, { quoteAmount: abs(quoteAmount), tokenAmount: abs(tokenAmount), isBuy: quoteAmount < 0n })
      continue
    }
    const { quoteAmount, tokenAmount, isBuy } = lastSwap.get(key)!
    const toQuote = (amount: bigint) => lower(args.currency) === quote ? amount : amount * quoteAmount / tokenAmount
    const fee = BigInt(args.feeAmount), tax = BigInt(args.taxAmount)
    const surcharge = label === LABELS.INSTANT && isBuy ? tax : 0n
    addFee(quote, toQuote(fee + tax), toQuote(fee / TREASURY_DIVISOR + surcharge), label)
  }

  const newLaunches = launches.filter((log: any) => log.blockNumber >= fromBlock)
  if (newLaunches.length) {
    // Both factories charge the Classic factory's launchFee
    const launchFee = BigInt(await options.api.call({ target: CLASSIC_FACTORY, abi: 'uint256:launchFee' }))
    const creationFees = launchFee * BigInt(newLaunches.length)
    addFee(ADDRESSES.null, creationFees, creationFees, LABELS.CREATION)
  }

  return result
}

const Fees = {
  [LABELS.CURVE]: 'Trading fees, creator taxes and opening surcharges paid on bonding curve buys and sells.',
  [LABELS.GRADUATED]: 'Trading fees and creator taxes charged on swaps in graduated Uniswap v4 pools.',
  [LABELS.INSTANT]: 'Trading fees, opening surcharges and token program charges on swaps in Instant V2 pools.',
  [LABELS.CREATION]: 'Flat ETH fee paid for each token launch.',
}

const Revenue = {
  [LABELS.CURVE]: '20% of trading fees and all opening surcharges, kept by the treasury.',
  [LABELS.GRADUATED]: '20% of trading fees, kept by the treasury.',
  [LABELS.INSTANT]: '20% of trading fees and all opening surcharges, kept by the treasury.',
  [LABELS.CREATION]: 'All token creation fees, kept by the treasury.',
}

const SupplySideRevenue = {
  [LABELS.CURVE]: '80% of trading fees and all creator taxes, paid to token creators and token buybacks.',
  [LABELS.GRADUATED]: '80% of trading fees and all creator taxes, paid to token creators and token buybacks.',
  [LABELS.INSTANT]: '80% of trading fees paid to token creators, plus sell charges that fund holder rewards, burns or liquidity.',
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.INK],
  start: '2026-12-21',
  methodology: {
    Volume: 'Quote-token value of every buy and sell on the Classic bonding curves. Trades in graduated and Instant V2 pools happen on Uniswap v4 and are not counted.',
    Fees: 'Trading fees, creator taxes and opening surcharges paid on KrakinK token trades, plus token creation fees.',
    Revenue: '20% of trading fees, plus all opening surcharges and token creation fees, kept by the treasury.',
    ProtocolRevenue: '20% of trading fees, plus all opening surcharges and token creation fees, kept by the treasury.',
    SupplySideRevenue: '80% of trading fees, plus all creator taxes and token program charges, paid to token creators and token-specific programs.',
  },
  breakdownMethodology: { Fees, Revenue, ProtocolRevenue: Revenue, SupplySideRevenue },
}

export default adapter
