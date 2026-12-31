// Open Limit Order (OLO): a fully on-chain limit order book, one OloBook contract per chain.
// Core contracts and event definitions: https://github.com/limitorder-org/v1-core
// Addresses: https://docs.limitorder.org (Supported networks)
//
// Every trade is a taker filling resting orders in the book, logged by the book as one Take event (an OloRouter swap
// logs the book's Take too, with the router as the taker, and no event of its own), so Take events count each trade
// once. Take.quote is the trade's value in the market's quote token before the fee, and Take.fee is the taker fee, also
// in the quote token. Makers pay no fee. Each version of a market carries its maker share (makerBps, the part of the
// fee paid to the makers whose orders were filled); the rest goes to the protocol's fee pot.

import { FetchOptions, SimpleAdapter } from '../../adapters/types'
import { CHAIN } from '../../helpers/chains'

// The same address on every chain (deployed 2026-12-07)
const BOOK = '0xBF6fF6396D192a8e34F986203E745A95CF34b780'

// fromBlock: the book's deployment block on each chain
const chainConfig: Record<string, { fromBlock: number; start: string }> = {
  [CHAIN.ETHEREUM]: { fromBlock: 26577164, start: '2026-12-07' },
  [CHAIN.BSC]: { fromBlock: 137923465, start: '2026-12-07' },
  // Also deployed on Base (same address, fromBlock 67210230), left out while it has no activity
  [CHAIN.ROBINHOOD]: { fromBlock: 132119135, start: '2026-12-07' },
}

const EVENTS = {
  // a market's listing: its tokens and its config word C at version 1
  MarketListed: 'event MarketListed(uint32 indexed marketId, address base, address quote, uint256 config)',
  // each later version of a market (a fee or a maker share change): its config word C
  MarketConfigSet: 'event MarketConfigSet(uint32 indexed marketId, uint16 version, uint256 config)',
  // one take: marketKey = marketId << 16 | version
  Take: 'event Take(uint48 indexed marketKey, address indexed taker, uint256 packed, uint256 baseAmount, uint256 quote, uint256 fee, bytes fills)',
}

// Config word C: makerBps in bits 174-187, the market key (marketId << 16 | version) in bits 208-255
const makerBpsOf = (config: bigint) => (config >> 174n) & 0x3fffn
const marketKeyOf = (config: bigint) => config >> 208n

const METRIC = {
  TAKER_FEES: 'Taker Fees',
  TAKER_FEES_TO_MAKERS: 'Taker Fees To Makers',
  TAKER_FEES_TO_PROTOCOL: 'Taker Fees To Protocol',
}

const fetch = async (options: FetchOptions) => {
  const { fromBlock } = chainConfig[options.chain]
  const dailyVolume = options.createBalances()
  const dailyFees = options.createBalances()
  const dailySupplySideRevenue = options.createBalances()
  const dailyRevenue = options.createBalances()

  // Markets are listed permissionlessly: read every market and version from the book's own logs
  const [listed, versions] = await Promise.all([
    options.getLogs({ target: BOOK, eventAbi: EVENTS.MarketListed, fromBlock, cacheInCloud: true }),
    options.getLogs({ target: BOOK, eventAbi: EVENTS.MarketConfigSet, fromBlock, cacheInCloud: true }),
  ])
  const quoteOf: Record<string, string> = {}
  const makerBps: Record<string, bigint> = {}
  for (const l of listed) {
    quoteOf[BigInt(l.marketId).toString()] = l.quote
    makerBps[marketKeyOf(BigInt(l.config)).toString()] = makerBpsOf(BigInt(l.config))
  }
  for (const v of versions) makerBps[marketKeyOf(BigInt(v.config)).toString()] = makerBpsOf(BigInt(v.config))

  const takes = await options.getLogs({ target: BOOK, eventAbi: EVENTS.Take })
  for (const t of takes) {
    const key = BigInt(t.marketKey)
    const quote = quoteOf[(key >> 16n).toString()]
    const bps = makerBps[key.toString()]
    if (!quote || bps === undefined) throw new Error(`OLO ${options.chain}: Take on unknown market key ${key}`)
    const fee = BigInt(t.fee)
    const toMakers = (fee * bps) / 10000n
    dailyVolume.add(quote, t.quote)
    dailyFees.add(quote, fee, METRIC.TAKER_FEES)
    dailySupplySideRevenue.add(quote, toMakers, METRIC.TAKER_FEES_TO_MAKERS)
    dailyRevenue.add(quote, fee - toMakers, METRIC.TAKER_FEES_TO_PROTOCOL)
  }

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailySupplySideRevenue,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
  }
}

const methodology = {
  Volume: 'Value of every trade filled in the OloBook order book, in its quote token, before the taker fee.',
  Fees: 'Taker fees paid on every trade, a fixed rate per market in its quote token; makers pay no fee.',
  UserFees: 'Taker fees paid by traders on every trade.',
  SupplySideRevenue: "The part of the taker fees paid to the makers whose orders were filled, at each market's maker share (100% on every market today).",
  Revenue: "The part of the taker fees kept by the protocol, the fee less the makers' share (0 on every market today).",
  ProtocolRevenue: "The part of the taker fees sent to the protocol's fee pot, the fee less the makers' share (0 on every market today).",
}

const breakdownMethodology = {
  Fees: { [METRIC.TAKER_FEES]: 'Taker fees paid on trades filled in the order book.' },
  UserFees: { [METRIC.TAKER_FEES]: 'Taker fees paid on trades filled in the order book.' },
  SupplySideRevenue: { [METRIC.TAKER_FEES_TO_MAKERS]: "Taker fees paid to the makers whose orders were filled, at the market's maker share." },
  Revenue: { [METRIC.TAKER_FEES_TO_PROTOCOL]: "Taker fees kept by the protocol: the fee less the makers' share." },
  ProtocolRevenue: { [METRIC.TAKER_FEES_TO_PROTOCOL]: "Taker fees kept by the protocol: the fee less the makers' share." },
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
