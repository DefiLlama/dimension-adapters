import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { base58Encode, findProgramAddress, getAccountBuffers } from "../helpers/solana";

// Open interest = collateral locked behind open positions, read from Pascal's program accounts.
// Account layouts and formula: https://docs.pascal.trade/#reading-onchain-data (accounts listed at #state).
const PROGRAM_ID = '3vCgc3aL1D6acmtiqtUgRSRDhep4PnVgs4jk86dGpg7j' // https://docs.pascal.trade/#program
const CONFIG_ACCOUNT = 'AxWthyFbKcMzo62U11HBp7ipsR6g8dy3987NBiCt6XYh' // Config PDA, registers the shards below
const POSITIONS_ACCOUNT = '6NGtecwsNdvm3qT1F7ARruQ4eZpbBNfZcn4D33pj3dVv'
const MARKETS_ACCOUNT = '8hktgNpvPg72bqbDwNorJhGsz9D1Vo7cHMN9jKei1Cb1'
const PRICE_ONE = 1_000_000n // prices are 1e6 fixed point

// Account layouts: little-endian, offsets from the start of the account or row, no discriminator.
const CONFIG_SIZE = 9440
const POSITIONS_MAX = 600_000
const POSITION_SIZE = 16
const MARKETS_MAX = 87_500
const MARKET_SIZE = 112
const MARKET_OPEN = 1
const MARKET_RESOLVED = 2
const MECE_EVENT_SIZE = 552
const EVENT_CODE_LEN = 30

const decodeConfig = (b: Buffer) => ({
  positionShardCount: b[131],
  marketShardCount: b[132],
  positionShard0: base58Encode(b.subarray(454, 486)),
  marketShard0: base58Encode(b.subarray(774, 806)),
})

const decodePosition = (b: Buffer, i: number) => ({
  size: b.readBigInt64LE(i * POSITION_SIZE), // > 0 long, < 0 short, 0 empty row
  marketIndex: b.readUInt32LE(i * POSITION_SIZE + 8),
})

const decodeMarket = (b: Buffer, i: number) => {
  const row = b.subarray(i * MARKET_SIZE, (i + 1) * MARKET_SIZE)
  const symbol = row.subarray(12, 44)
  return {
    symbol: symbol.subarray(0, symbol.indexOf(0) === -1 ? 32 : symbol.indexOf(0)).toString('latin1'), // "EVENT.MARKET"
    status: row[52],
    inMeceEvent: (row[53] & 1) === 1,
  }
}

const decodeMeceEvent = (b: Buffer) => ({
  code: b.subarray(0, EVENT_CODE_LEN),
  marketIndices: Array.from({ length: b[30] }, (_, i) => b.readUInt32LE(32 + 4 * i)), // the event's unresolved markets
  cumulativeResolution: b.readBigUInt64LE(544),
})

const paddedEventCode = (code: string) => Buffer.concat([Buffer.from(code, 'latin1'), Buffer.alloc(EVENT_CODE_LEN - code.length)])
const meceEventPda = (code: string) => findProgramAddress([Buffer.from('mece'), paddedEventCode(code)], PROGRAM_ID)[0]

// Open markets, split into ordinary markets and MECE events keyed by event code (the part of the symbol before '.').
function openMarkets(markets: Buffer) {
  if (markets?.length !== MARKETS_MAX * MARKET_SIZE + 8) throw new Error(`pascal-oi: unexpected markets account size ${markets?.length}`)
  const ordinary: number[] = []
  const events = new Map<string, number[]>()
  for (let m = 0; m < MARKETS_MAX; m++) {
    const { symbol, status, inMeceEvent } = decodeMarket(markets, m)
    if (status !== MARKET_OPEN) continue
    if (!inMeceEvent) { ordinary.push(m); continue }
    const dot = symbol.indexOf('.')
    if (dot < 1 || dot > EVENT_CODE_LEN) throw new Error(`pascal-oi: MECE market ${m} has no event code`)
    const code = symbol.slice(0, dot)
    events.set(code, [...(events.get(code) ?? []), m])
  }
  return { ordinary, events }
}

// True if the event account read at any later slot still describes the snapshot. Only a market resolving changes
// cumulative_resolution, and it also removes that market from the event's list (MeceEvent::resolve_market), so if the
// list still equals the snapshot's open markets of the event, cumulative_resolution is the snapshot's too.
function eventMatchesSnapshot(code: string, openEventMarkets: number[], account: Buffer | undefined) {
  if (account?.length !== MECE_EVENT_SIZE) return false // e.g. just designated, or read from a lagging node
  const event = decodeMeceEvent(account)
  if (!event.code.equals(paddedEventCode(code))) throw new Error(`pascal-oi: MECE event account for ${code} has a different code`)
  return [...event.marketIndices].sort((a, b) => a - b).join() === [...openEventMarkets].sort((a, b) => a - b).join()
}

// Config, Positions and Markets come from one getMultipleAccounts request, so they are one consistent snapshot. The
// MECE event accounts (one per event, possibly thousands) are read after it in batches; each is checked against the
// snapshot, and if a market resolved in between we take a fresh snapshot.
async function readSnapshot() {
  let stale: string[] = []
  for (let attempt = 0; attempt < 3; attempt++) {
    const [config, positions, markets] = await getAccountBuffers({ chain: CHAIN.SOLANA, accounts: [CONFIG_ACCOUNT, POSITIONS_ACCOUNT, MARKETS_ACCOUNT] })
    const { ordinary, events } = openMarkets(markets)
    const codes = [...events.keys()]
    const eventAccounts = await getAccountBuffers({ chain: CHAIN.SOLANA, accounts: codes.map(meceEventPda) })
    stale = codes.filter((code, i) => !eventMatchesSnapshot(code, events.get(code)!, eventAccounts[i]))
    if (stale.length === 0) {
      const eventByCode = new Map(codes.map((code, i) => [code, decodeMeceEvent(eventAccounts[i])]))
      return { config, positions, markets, ordinary, events, eventByCode }
    }
  }
  throw new Error(`pascal-oi: MECE events ${stale.join()} kept changing between reads`)
}

// Only shard 0 exists today; how market indices map to further shards is not defined yet, so fail rather than guess.
function assertSingleShard(config: Buffer, positions: Buffer) {
  if (config?.length !== CONFIG_SIZE) throw new Error(`pascal-oi: unexpected config account size ${config?.length}`)
  const { positionShardCount, marketShardCount, positionShard0, marketShard0 } = decodeConfig(config)
  if (positionShardCount !== 1 || marketShardCount !== 1) throw new Error(`pascal-oi: expected 1 positions and 1 markets shard, got ${positionShardCount} / ${marketShardCount}`)
  if (positionShard0 !== POSITIONS_ACCOUNT || marketShard0 !== MARKETS_ACCOUNT) throw new Error('pascal-oi: positions/markets shard 0 differs from the hardcoded accounts')
  if (positions?.length !== POSITIONS_MAX * POSITION_SIZE + 8) throw new Error(`pascal-oi: unexpected positions account size ${positions?.length}`)
}

// Long and short contracts per open market. Positions of a resolved market are settled at the resolution price and
// only wait to be cleared, so they are not open interest.
function sumOpenPositions(positions: Buffer, markets: Buffer, openMarketIndices: Set<number>) {
  const long = new Map<number, bigint>()
  const short = new Map<number, bigint>()
  for (let i = 0; i < POSITIONS_MAX; i++) {
    const { size, marketIndex } = decodePosition(positions, i)
    if (size === 0n) continue
    if (!openMarketIndices.has(marketIndex)) {
      if (marketIndex >= MARKETS_MAX) throw new Error(`pascal-oi: position ${i} points at market ${marketIndex}`)
      const { status } = decodeMarket(markets, marketIndex)
      if (status !== MARKET_RESOLVED) throw new Error(`pascal-oi: position ${i} in market ${marketIndex} with status ${status}`)
      continue
    }
    if (size > 0n) long.set(marketIndex, (long.get(marketIndex) ?? 0n) + size)
    else short.set(marketIndex, (short.get(marketIndex) ?? 0n) - size)
  }
  return {
    longOf: (m: number) => long.get(m) ?? 0n,
    shortOf: (m: number) => short.get(m) ?? 0n,
  }
}
type OpenPositions = ReturnType<typeof sumOpenPositions>

// Ordinary market: every long is matched by a short, and each pair locks $1. Returns micro-USD.
function lockedInOrdinaryMarket(m: number, { longOf, shortOf }: OpenPositions) {
  if (longOf(m) !== shortOf(m)) throw new Error(`pascal-oi: market ${m} is not in a MECE event but long ${longOf(m)} != short ${shortOf(m)}`)
  return longOf(m) * PRICE_ONE
}

// MECE event: exactly one of its markets pays $1, and collateral returns move a trader's positions in every market of
// the event by the same size. So k = long - short is the same in every unresolved market, and whichever market wins,
// the event pays sum(short) + T * k, where T = 1 - cumulative_resolution is the payout still to come. Returns micro-USD.
// Example (2026-12-07): FED_DECISION_26DEC, k = 57,633 on 5 markets, locked = 66,166 + 57,633 = $123,799.
function lockedInMeceEvent(code: string, markets: number[], event: ReturnType<typeof decodeMeceEvent>, { longOf, shortOf }: OpenPositions) {
  const nets = new Set(markets.map(m => longOf(m) - shortOf(m)))
  if (nets.size !== 1) throw new Error(`pascal-oi: MECE event ${code} markets have different net positions ${[...nets].join()}`)
  const k = [...nets][0]
  const remainingPayout = PRICE_ONE - event.cumulativeResolution // T, 1e6 fixed point
  const locked = markets.reduce((sum, m) => sum + shortOf(m), 0n) * PRICE_ONE + remainingPayout * k
  if (locked < 0n) throw new Error(`pascal-oi: negative locked collateral for MECE event ${code}`)
  return locked
}

const fetch = async (options: FetchOptions) => {
  const { config, positions, markets, ordinary, events, eventByCode } = await readSnapshot()
  assertSingleShard(config, positions)

  const open = sumOpenPositions(positions, markets, new Set([...ordinary, ...[...events.values()].flat()]))
  let lockedMicro = 0n
  for (const m of ordinary) lockedMicro += lockedInOrdinaryMarket(m, open)
  for (const [code, eventMarkets] of events) lockedMicro += lockedInMeceEvent(code, eventMarkets, eventByCode.get(code)!, open)

  const openInterestAtEnd = options.createBalances()
  openInterestAtEnd.addUSDValue(Number(lockedMicro) / 1e6)
  return { openInterestAtEnd }
}

const adapter: SimpleAdapter = {
  version: 2,
  fetch,
  chains: [CHAIN.SOLANA],
  runAtCurrTime: true, // current on-chain snapshot only, no historical account state over RPC
  pullHourly: false, // snapshot read at run time, not a per-window flow
  methodology: {
    OpenInterest: "USDC collateral locked against open positions in Pascal prediction markets that have not resolved, i.e. Pascal's vault balance minus traders' free collateral, accrued exchange fees, the user reward pool and queued deposits. Computed from Pascal's on-chain positions, markets and event accounts at $1 per contract. In a mutually exclusive, collectively exhaustive (MECE) event (https://docs.pascal.trade/#mece-events), exactly one market pays out, so a contract held in every market of the event counts $1 in total; in other markets each contract counts $1.",
  },
}

export default adapter
