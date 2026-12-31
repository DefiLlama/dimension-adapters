import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { base58Encode, findProgramAddress, getAccountBuffers } from "../helpers/solana";

// Account layouts and OI formula: https://docs.pascal.trade/#reading-onchain-data
const PROGRAM_ID = '3vCgc3aL1D6acmtiqtUgRSRDhep4PnVgs4jk86dGpg7j'
const CONFIG_ACCOUNT = 'AxWthyFbKcMzo62U11HBp7ipsR6g8dy3987NBiCt6XYh'
const POSITIONS_ACCOUNT = '6NGtecwsNdvm3qT1F7ARruQ4eZpbBNfZcn4D33pj3dVv'
const MARKETS_ACCOUNT = '8hktgNpvPg72bqbDwNorJhGsz9D1Vo7cHMN9jKei1Cb1'
const POSITION_COUNT = 600_000
const POSITION_SIZE = 16
const MARKET_COUNT = 87_500
const MARKET_SIZE = 112
const MARKET_OPEN = 1
const EVENT_CODE_LENGTH = 30

// Only shard 0 exists today; positions in further shards would be missed.
function assertSingleShard(config: Buffer) {
  const positionShards = config[131]
  const marketShards = config[132]
  if (positionShards !== 1 || marketShards !== 1) throw new Error(`pascal-oi: expected 1 positions and 1 markets shard, got ${positionShards} / ${marketShards}`)
  if (base58Encode(config.subarray(454, 486)) !== POSITIONS_ACCOUNT || base58Encode(config.subarray(774, 806)) !== MARKETS_ACCOUNT) throw new Error('pascal-oi: shard 0 accounts changed')
}

function openMarkets(markets: Buffer) {
  const ordinary: number[] = []
  const meceEvents = new Map<string, number[]>()
  for (let m = 0; m < MARKET_COUNT; m++) {
    const row = markets.subarray(m * MARKET_SIZE, (m + 1) * MARKET_SIZE)
    if (row[52] !== MARKET_OPEN) continue
    if ((row[53] & 1) === 0) { ordinary.push(m); continue }
    const eventCode = row.subarray(12, 44).toString('latin1').split('.')[0] // symbol is "EVENT.MARKET"
    meceEvents.set(eventCode, [...(meceEvents.get(eventCode) ?? []), m])
  }
  return { ordinary, meceEvents }
}

function sumPositions(positions: Buffer) {
  const long = new Map<number, number>()
  const short = new Map<number, number>()
  for (let i = 0; i < POSITION_COUNT; i++) {
    const size = Number(positions.readBigInt64LE(i * POSITION_SIZE))
    if (size === 0) continue
    const market = positions.readUInt32LE(i * POSITION_SIZE + 8)
    if (size > 0) long.set(market, (long.get(market) ?? 0) + size)
    else short.set(market, (short.get(market) ?? 0) - size)
  }
  return { longOf: (m: number) => long.get(m) ?? 0, shortOf: (m: number) => short.get(m) ?? 0 }
}

const meceEventAccount = (code: string) => {
  const paddedCode = Buffer.alloc(EVENT_CODE_LENGTH)
  paddedCode.write(code, 'latin1')
  return findProgramAddress([Buffer.from('mece'), paddedCode], PROGRAM_ID)[0]
}

const fetch = async (_: FetchOptions) => {
  const [config, positions, markets] = await getAccountBuffers({ chain: CHAIN.SOLANA, accounts: [CONFIG_ACCOUNT, POSITIONS_ACCOUNT, MARKETS_ACCOUNT] })
  assertSingleShard(config!)
  const { ordinary, meceEvents } = openMarkets(markets!)
  const { longOf, shortOf } = sumPositions(positions!)
  const eventCodes = [...meceEvents.keys()]
  const eventAccounts = await getAccountBuffers({ chain: CHAIN.SOLANA, accounts: eventCodes.map(meceEventAccount) })

  // Ordinary market: each long is matched by a short, and the pair locks $1.
  let openInterestAtEnd = ordinary.reduce((sum, m) => sum + longOf(m), 0)

  // MECE event: exactly one market pays $1. k = long - short is the same in every unresolved market,
  // so the event locks sum(short) + k x the payout still to come (1 - cumulative_resolution).
  eventCodes.forEach((code, i) => {
    const account = eventAccounts[i]
    if (!account) throw new Error(`pascal-oi: MECE event account for ${code} not found`)
    const remainingPayout = 1 - Number(account.readBigUInt64LE(544)) / 1e6
    const eventMarkets = meceEvents.get(code)!
    const k = longOf(eventMarkets[0]) - shortOf(eventMarkets[0])
    openInterestAtEnd += eventMarkets.reduce((sum, m) => sum + shortOf(m), 0) + k * remainingPayout
  })

  return { openInterestAtEnd }
}

const adapter: SimpleAdapter = {
  version: 2,
  fetch,
  chains: [CHAIN.SOLANA],
  runAtCurrTime: true, // reads current account state; past state is not available over RPC
  methodology: {
    OpenInterest: "USDC collateral locked behind open positions in unresolved Pascal prediction markets, read from Pascal's on-chain position, market and event accounts: $1 per matched long/short contract pair. In mutually exclusive events, where exactly one market pays $1, the locked collateral is the event's short contracts plus its net long contracts times the payout still to come.",
  },
}

export default adapter
