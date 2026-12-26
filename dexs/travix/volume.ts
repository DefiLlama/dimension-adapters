export const API = 'https://beta.perp.travix.finance/api/v1/explorer'
const SCALE = 10n ** 18n
type Trade = {
  tx_hash: string
  trade_index: number
  block_height: string
  tx_index: number
  block_time: string
  price: string
  quantity: string
  notional: string
}
type Page = { error: number; trades: Trade[]; next_cursor: string }
export type Get = (url: string) => Promise<any>

function units(value: string): bigint {
  if (!/^\d+(\.\d{1,18})?$/.test(value)) throw new Error('Invalid decimal amount')
  const [whole, fraction = ''] = value.split('.')
  return BigInt(whole) * SCALE + BigInt(fraction.padEnd(18, '0'))
}

export async function volumeBetween(start: number, end: number, get: Get) {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start)
    throw new Error('Invalid time range')
  const blocks = await get(API + '/blocks?limit=1')
  const indexedTime = Number(blocks.blocks?.[0]?.time)
  if (blocks.error !== 1 || !Number.isSafeInteger(indexedTime) || indexedTime < end)
    throw new Error('Explorer has not indexed the complete requested interval')

  let cursor = ''
  let amount = 0n
  let count = 0
  let previous: [bigint, number, number] | undefined
  const cursors = new Set<string>()
  const identities = new Set<string>()
  // Bound pagination in case the explorer keeps returning new cursors.
  for (let pageNumber = 0; pageNumber < 1000; pageNumber++) {
    const page: Page = await get(API + '/trades?limit=100&cursor=' + encodeURIComponent(cursor))
    if (page.error !== 1 || !Array.isArray(page.trades)) throw new Error('Explorer trade query failed')
    for (const trade of page.trades) {
      if (!/^[0-9a-f]{64}$/i.test(trade.tx_hash) || !Number.isSafeInteger(trade.trade_index) || trade.trade_index < 0)
        throw new Error('Invalid trade identity')
      const key = trade.tx_hash + ':' + trade.trade_index
      if (identities.has(key)) throw new Error('Duplicate trade across pages')
      identities.add(key)
      const order: [bigint, number, number] = [BigInt(trade.block_height), trade.tx_index, trade.trade_index]
      if (previous && (order[0] > previous[0] || (order[0] === previous[0] &&
        (order[1] > previous[1] || (order[1] === previous[1] && order[2] >= previous[2])))))
        throw new Error('Trade pagination is not strictly descending')
      previous = order
      const timestamp = Number(trade.block_time)
      if (!Number.isSafeInteger(timestamp) || timestamp <= 0) throw new Error('Invalid trade timestamp')
      // Use block confirmation time for [start, end). The UI may use fill creation time.
      if (timestamp < start) return { amount: format(amount), count }
      if (timestamp >= end) continue
      const product = units(trade.price) * units(trade.quantity)
      const notional = units(trade.notional)
      if (product <= 0n || (product + SCALE / 2n) / SCALE !== notional)
        throw new Error('Trade notional does not match price times quantity')
      amount += notional
      count++
    }
    const next = page.next_cursor
    if (next == null || next === '') return { amount: format(amount), count }
    if (typeof next !== 'string' || !next.trim() || !page.trades.length || cursors.has(next)) throw new Error('Invalid pagination cursor')
    cursors.add(next)
    cursor = next
  }
  throw new Error('Trade pagination budget exceeded')
}

function format(amount: bigint) {
  return (amount / SCALE).toString() + '.' + (amount % SCALE).toString().padStart(18, '0')
}
