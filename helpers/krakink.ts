import { FetchOptions } from '../adapters/types'
import { CHAIN } from './chains'
import ADDRESSES from './coreAssets.json'

// Ink deployment: https://explorer.inkonchain.com/address/0x7e038e8ceedab75294f9c41a9f670f4cfcbda704
const factory = '0x7e038e8ceedab75294f9c41a9f670f4cfcbda704'
// https://explorer.inkonchain.com/address/0x1df678dc7b628707ab961ed19c61c1182fb12844
const instant = '0x1df678dc7b628707ab961ed19c61c1182fb12844'
// https://explorer.inkonchain.com/address/0x882bd944bde7349d9e114da7cdead36039c0a044
const classicHook = '0x882bd944bde7349d9e114da7cdead36039c0a044'
// https://explorer.inkonchain.com/address/0x360e68faccca8ca495c1b759fd9eee466db9fb32
const manager = '0x360e68faccca8ca495c1b759fd9eee466db9fb32'
// First deployment block: https://explorer.inkonchain.com/block/64375624
const deploymentBlock = 64375624
// InkTideBondingCurve.protocolFeeShareBps and Instant V2 sweep allocate 20% of base fees to treasury.
const treasuryDivisor = 5n
const launch = 'event TokenLaunched(address indexed token,address indexed curve,address indexed deployer,address pairToken,uint256 launchConfigId,uint256 graduationThreshold)'
const lower = (s: string) => s.toLowerCase()
const abs = (x: bigint) => x < 0n ? -x : x
const index = (l: any): number => l.logIndex ?? l.index
const order = (a: any, b: any) => a.blockNumber - b.blockNumber || index(a) - index(b)

export const config = { version: 2, pullHourly: true, start: '2026-12-21', chains: [CHAIN.INK] }

export async function measure(o: FetchOptions, fees: boolean) {
  const dailyVolume = o.createBalances(), dailyFees = o.createBalances()
  const dailyRevenue = o.createBalances(), dailySupplySideRevenue = o.createBalances()
  const result = fees ? { dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue, dailySupplySideRevenue } : { dailyVolume }
  const end = await o.getToBlock(), start = Math.max(deploymentBlock, await o.getFromBlock())
  if (end < start) return result
  const read = (target: string | string[], eventAbi: string, history = false, extra = {}) =>
    Array.isArray(target) && !target.length ? Promise.resolve([]) : o.getLogs({
      ...(typeof target === 'string' ? { target } : { targets: target }), eventAbi, entireLog: true, parseLog: true,
      fromBlock: history ? deploymentBlock : start, toBlock: end, cacheInCloud: history, maxBlockRange: 10000, ...extra,
    })
  const launches = await read([factory, instant], launch, true)
  const curves = new Map<string, string>(), quotes = new Map<string, string>()
  for (const l of launches) {
    quotes.set(lower(l.args.token), lower(l.args.pairToken))
    if (lower(l.address) === factory) curves.set(lower(l.args.curve), lower(l.args.pairToken))
  }
  const targets = [...curves.keys()]
  const buy = 'event CurveBuy(address indexed buyer,address indexed recipient,uint256 quoteIn,uint256 tokensOut,uint256 fee,uint256 tax)'
  const sell = 'event CurveSell(address indexed seller,address indexed recipient,uint256 tokensIn,uint256 quoteOut,uint256 fee,uint256 tax)'
  const classic = [...await read(targets, buy), ...await read(targets, sell)]
  const key = (l: any) => l.transactionHash + ':' + lower(l.address)
  const surcharges = new Map<string, bigint>()
  if (fees) classic.push(...await read(targets, 'event SnipeTaxCharged(address indexed recipient,uint256 amount)'))
  function fee(asset: string, total: bigint, protocol: bigint, label: string) {
    dailyFees.add(asset, total, label)
    dailyRevenue.add(asset, protocol, label)
    dailySupplySideRevenue.add(asset, total - protocol, label)
  }
  for (const l of classic.sort(order)) {
    const quote = curves.get(lower(l.address))!, a = l.args
    if (a.amount !== undefined) {
      surcharges.set(key(l), BigInt(a.amount))
      continue
    }
    const surcharge = surcharges.get(key(l)) ?? 0n
    surcharges.delete(key(l))
    const charge = BigInt(a.fee) + BigInt(a.tax)
    if (fees) fee(quote, charge, (BigInt(a.fee) - surcharge) / treasuryDivisor + surcharge, 'Classic curve')
    else dailyVolume.add(quote, a.quoteIn ?? (BigInt(a.quoteOut) + charge), 'Classic curve')
  }
  const pools = new Map<string, { token: string, quote: string, label: string }>()
  for (const l of await read(classicHook, 'event PoolRegistered(bytes32 indexed poolId,address memecoin,address quoteToken,address creator)', true))
    pools.set(l.args.poolId, { token: lower(l.args.memecoin), quote: lower(l.args.quoteToken), label: 'Classic graduated' })
  for (const l of await read(instant, 'event Seeded(address indexed token,bytes32 indexed poolId,uint128 liquidity,uint256 deposited,uint256 lockedDust)', true)) {
    const token = lower(l.args.token), quote = quotes.get(token)
    if (!quote) throw Error('Missing KrakinK Instant launch')
    pools.set(l.args.poolId, { token, quote, label: 'Instant V2' })
  }
  const swap = 'event Swap(bytes32 indexed id,address indexed sender,int128 amount0,int128 amount1,uint160 sqrtPriceX96,uint128 liquidity,int24 tick,uint24 fee)'
  const ids = [...pools.keys()], logs = []
  for (let i = 0; i < ids.length; i += 50)
    logs.push(...await read(manager, swap, false, { extraTopics: [ids.slice(i, i + 50)] }))
  if (fees) logs.push(...await read([classicHook, instant], 'event HookFeeCollected(bytes32 indexed poolId,address currency,uint256 feeAmount,uint256 taxAmount)'))
  // PoolManager emits Swap before afterSwap. Multiple charges can belong to the same swap.
  const lastSwap = new Map<string, { quoteAmount: bigint, tokenAmount: bigint, buy: boolean }>()
  for (const l of logs.sort(order)) {
    const a = l.args, id = a.id ?? a.poolId, pool = pools.get(id)
    if (!pool) throw Error('Unexpected KrakinK pool')
    const k = l.transactionHash + ':' + id
    if (a.id !== undefined) {
      const quoteFirst = pool.quote < pool.token
      const q = BigInt(quoteFirst ? a.amount0 : a.amount1), t = BigInt(quoteFirst ? a.amount1 : a.amount0)
      lastSwap.set(k, { quoteAmount: abs(q), tokenAmount: abs(t), buy: q < 0n })
      if (!fees) dailyVolume.add(pool.quote, abs(q), pool.label)
    } else {
      const trade = lastSwap.get(k)
      if (!trade) throw Error('Missing originating swap for hook fee')
      const currency = lower(a.currency)
      if (currency !== pool.quote && currency !== pool.token) throw Error('Unexpected fee currency')
      const value = (n: bigint) => currency === pool.quote ? n : n * trade.quoteAmount / trade.tokenAmount
      const base = BigInt(a.feeAmount), tax = BigInt(a.taxAmount)
      const treasuryTax = pool.label === 'Instant V2' && trade.buy ? tax : 0n
      fee(pool.quote, value(base + tax), value(base / treasuryDivisor + treasuryTax), pool.label)
    }
  }
  // Both factories charge the Classic factory's current launchFee. Replay same-block changes in log order.
  if (fees) {
    const created = launches.filter(l => l.blockNumber >= start)
    if (created.length) {
      const updates = await read(factory, 'event LaunchFeeUpdated(uint256 launchFee)')
      // Start at the first creation. At most one archive read, regardless of launch count.
      created.sort(order)
      updates.sort(order)
      const first = created[0]
      const prior = updates.filter(u => order(u, first) < 0)
      let price = BigInt(prior.length ? prior[prior.length - 1].args.launchFee :
        await o.api.call({ target: factory, abi: 'uint256:launchFee', block: first.blockNumber - 1 }))
      let next = prior.length
      for (const creation of created) {
        while (next < updates.length && order(updates[next], creation) < 0)
          price = BigInt(updates[next++].args.launchFee)
        fee(ADDRESSES.null, price, price, 'Token creation')
      }
    }
  }
  return result
}
