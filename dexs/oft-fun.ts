import ADDRESSES from '../helpers/coreAssets.json'
import { Balances } from '@defillama/sdk'
import { FetchOptions, SimpleAdapter } from '../adapters/types'
import { CHAIN } from '../helpers/chains'
import { METRIC } from '../helpers/metrics'

// oft.fun: meme-token launchpad on Anubis. Every Launched Token trades against its Quote Token ($OFT or DAI)
// on a bonding curve (a Uniswap v4 pool under the OftHook) until it graduates into a RocketSwap V3 pool, where
// oft.fun's liquidity is locked for good and its collected fees are split by the FeeRouter like curve fees.
const LAUNCHER = '0x050aCFbaeb27c4101f38A1e662782b58fE1be6A5'
const HOOK = '0x4f6F8C83C1b238e58299777CE7E55eeF4e3A6aeC'
const FEE_ROUTER = '0x0FaA70c076c11E2C137692269A876EdF57030986'
const FEE_HARVESTER = '0x92c74EEF8dFcff3d3d9194c045a6b575E5551599'
// The V3 Position Lockers that hold each Graduated Pool position for good (current one first, then earlier releases).
const V3_LOCKERS = ['0x0Cf56557FbbFa1D86587C07Da9C27884b1c44224', '0x3c695c73359f0284EBDa03a52fA399584716f3Bb', '0xbDA88A1190824CAD76b4b42D268d72827958E13B']
const STATUS_GRADUATED = 3
const BATCH = 100

const OFT = '0x90ba17416946622b37a833580aaebb2512558858'
const DAI = ADDRESSES.anubi.DAI // ERC-20 mirror of gasDAI, Anubis's gas token
const OFT_COINGECKO_ID = 'off-the-feed-token'
// DefiLlama has a CoinGecko price for $OFT from 2026-12-26; before it, $OFT is valued in DAI at the reserves of the
// $OFT/DAI RocketSwap V2 pair (token0 = DAI, token1 = $OFT).
const CG_PRICE_START = 1798329600 // 2026-12-27 00:00 UTC
const OFT_DAI_PAIR = '0x5d064ebe2d7f46a11f4e238b75cb9588eb8120b1'
const GET_RESERVES = 'function getReserves() view returns (uint112 _reserve0, uint112 _reserve1, uint32 _blockTimestampLast)'
const QUOTES = [OFT, DAI.toLowerCase()] // the test Quote Token (VEDTFO) is left out

const LABEL = {
  tradingFees: METRIC.TRADING_FEES,
  graduatedPoolFees: 'Graduated Pool Fees',
  antiSniperFees: 'Anti-Sniper Fees',
  launchFees: 'Launch Fees',
  burnShare: 'Burn Share',
  treasuryShare: 'Treasury Share',
  launchFeesToTreasury: 'Launch Fees To Treasury',
  creatorShare: 'Creator Share',
  referralShare: 'Referral Share',
  lifePoolShare: 'Life Pool Share',
  lpShare: 'LP Share',
  harvestBounty: 'Harvest Bounty',
}

const TRADE_EVENT = 'event Trade(address indexed token, address indexed trader, uint256 quoteIn, uint256 quoteOut, uint256 tokensIn, uint256 tokensOut, uint256 fee, uint256 raised)'
// `toBuyback` is the Burn share: $OFT is burned. Since R13 the contract reports a non-$OFT Burn share as `toTreasury`;
// before R13 a DAI Burn share was converted to $OFT and burned.
const FEE_DISTRIBUTED_EVENT = 'event FeeDistributed(address indexed token, address indexed trader, address indexed referrer, uint256 fee, uint256 toBuyback, uint256 toLifePool, uint256 toCreator, uint256 toReferral, uint256 toLp, uint256 toKnights, uint256 toTreasury)'
// Anti-sniper surcharge on early buys: `kept` goes to the token's Life Pool, `overflow` above the (pre-R13) cap to the Burn share.
const SURCHARGE_CREDITED_EVENT = 'event SurchargeCredited(address indexed token, uint256 amount, uint256 kept, uint256 overflow)'
const LAUNCH_FEE_EVENT = 'event LaunchFee(address indexed token, uint256 amount)'
const V3_SWAP_EVENT = 'event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)'
// Fees collected from oft.fun's locked Graduated Pool positions, split like curve fees. A Fee Harvest reports the
// Launched-Token side it sold as one more event in the Quote Token, so every collected fee is counted once.
const COLLECTED_FEE_DISTRIBUTED_EVENT = 'event CollectedFeeDistributed(address indexed token, address indexed asset, uint256 fee, uint256 toBuyback, uint256 toLifePool, uint256 toCreator, uint256 toReferral, uint256 toLp, uint256 toKnights, uint256 toTreasury)'
// The Harvest Bounty paid to whoever runs a Fee Harvest comes out of the Treasury share.
const HARVESTED_EVENT = 'event Harvested(address indexed token, address indexed caller, uint256 quoteCollected, uint256 tokensSold, uint256 quoteFromSale, uint256 bounty, bool due)'

// Every graduated Launched Token and its locked Graduated Pool, read from chain state (no log history scan).
async function getGraduatedPools(options: FetchOptions): Promise<{ token: string, pool: string }[]> {
  const launched: string[] = []
  for (let start = 0; ; start += BATCH) {
    const calls = Array.from({ length: BATCH }, (_, i) => start + i)
    const batch = await options.api.multiCall({ target: LAUNCHER, abi: 'function allTokens(uint256) view returns (address)', calls, permitFailure: true })
    const found = batch.filter(Boolean)
    launched.push(...found)
    if (found.length < BATCH) break
  }
  const statuses = await options.api.multiCall({ target: HOOK, abi: 'function statusOf(address) view returns (uint8)', calls: launched })
  const graduated = launched.filter((_, i) => Number(statuses[i]) === STATUS_GRADUATED)
  const poolsByLocker = await Promise.all(V3_LOCKERS.map((target) =>
    options.api.multiCall({ target, abi: 'function poolOf(address) view returns (address)', calls: graduated, permitFailure: true })))
  return graduated.map((token, i) => {
    const pool = poolsByLocker.map((pools) => pools[i]).find((p) => p && p !== ADDRESSES.null)
    return { token: token.toLowerCase(), pool: pool?.toLowerCase() }
  }).filter((g): g is { token: string, pool: string } => !!g.pool)
}

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances()
  const dailyFees = options.createBalances()
  const dailyRevenue = options.createBalances()
  const dailyProtocolRevenue = options.createBalances()
  const dailyHoldersRevenue = options.createBalances()
  const dailySupplySideRevenue = options.createBalances()

  const [trades, feeLogs, surcharges, launchFees, collectedLogs, harvests, graduations] = await Promise.all([
    options.getLogs({ target: HOOK, eventAbi: TRADE_EVENT }),
    options.getLogs({ target: FEE_ROUTER, eventAbi: FEE_DISTRIBUTED_EVENT }),
    options.getLogs({ target: FEE_ROUTER, eventAbi: SURCHARGE_CREDITED_EVENT }),
    options.getLogs({ target: FEE_ROUTER, eventAbi: LAUNCH_FEE_EVENT }),
    options.getLogs({ target: FEE_ROUTER, eventAbi: COLLECTED_FEE_DISTRIBUTED_EVENT }),
    options.getLogs({ target: FEE_HARVESTER, eventAbi: HARVESTED_EVENT }),
    getGraduatedPools(options),
  ])

  const tokens = [...new Set([...trades, ...feeLogs, ...surcharges, ...collectedLogs, ...harvests].map((log) => log.token.toLowerCase())
    .concat(graduations.map((g) => g.token)))]
  const quotes = tokens.length
    ? await options.api.multiCall({ target: LAUNCHER, abi: 'function quoteOf(address) view returns (address)', calls: tokens, permitFailure: true })
    : []
  const quoteOf: Record<string, string> = {}
  tokens.forEach((token, i) => { if (quotes[i]) quoteOf[token] = quotes[i].toLowerCase() })

  let oftInDai: [bigint, bigint] | undefined // [daiReserve, oftReserve], set only before CG_PRICE_START
  if (options.startTimestamp < CG_PRICE_START) {
    const { _reserve0, _reserve1 } = await options.api.call({ target: OFT_DAI_PAIR, abi: GET_RESERVES })
    oftInDai = [BigInt(_reserve0), BigInt(_reserve1)]
  }

  const add = (balances: Balances, quote: string, amount: any, label?: string) => {
    if (quote !== OFT) balances.add(quote, amount, label)
    else if (oftInDai) balances.add(DAI, BigInt(amount) * oftInDai[0] / oftInDai[1], label)
    else balances.addCGToken(OFT_COINGECKO_ID, Number(amount) / 1e18, label)
  }
  const addRevenue = (quote: string, amount: any, label: string, holders: boolean) => {
    add(dailyRevenue, quote, amount, label)
    add(holders ? dailyHoldersRevenue : dailyProtocolRevenue, quote, amount, label)
  }

  // Graduated Pools: every swap. oft.fun's locked position holds nearly all of each pool's liquidity, and a pool has
  // no liquidity before its token graduates into it.
  const pools = graduations
    .map(({ token, pool }) => ({ pool, quote: quoteOf[token] }))
    .filter(({ quote }) => QUOTES.includes(quote))
  if (pools.length) {
    const [token0s, swapLogs] = await Promise.all([
      options.api.multiCall({ abi: 'address:token0', calls: pools.map((p) => p.pool), permitFailure: true }),
      options.getLogs({ targets: pools.map((p) => p.pool), eventAbi: V3_SWAP_EVENT, flatten: false }),
    ])
    pools.forEach(({ quote }, i) => {
      if (!token0s[i]) return
      const quoteIs0 = token0s[i].toLowerCase() === quote
      for (const log of swapLogs[i]) {
        const amount = BigInt(quoteIs0 ? log.amount0 : log.amount1)
        add(dailyVolume, quote, amount < 0n ? -amount : amount)
      }
    })
  }

  for (const log of trades) {
    const quote = quoteOf[log.token.toLowerCase()]
    if (!QUOTES.includes(quote)) continue
    add(dailyVolume, quote, BigInt(log.quoteIn) > 0n ? log.quoteIn : log.quoteOut)
  }

  for (const log of feeLogs) {
    const quote = quoteOf[log.token.toLowerCase()]
    if (!QUOTES.includes(quote)) continue
    add(dailyFees, quote, log.fee, LABEL.tradingFees)
    addRevenue(quote, log.toBuyback, LABEL.burnShare, true)
    addRevenue(quote, BigInt(log.toTreasury) + BigInt(log.toKnights), LABEL.treasuryShare, false)
    add(dailySupplySideRevenue, quote, log.toCreator, LABEL.creatorShare)
    add(dailySupplySideRevenue, quote, log.toReferral, LABEL.referralShare)
    add(dailySupplySideRevenue, quote, log.toLifePool, LABEL.lifePoolShare)
    add(dailySupplySideRevenue, quote, log.toLp, LABEL.lpShare)
  }

  for (const log of surcharges) {
    const quote = quoteOf[log.token.toLowerCase()]
    if (!QUOTES.includes(quote)) continue
    add(dailyFees, quote, log.amount, LABEL.antiSniperFees)
    add(dailySupplySideRevenue, quote, log.kept, LABEL.lifePoolShare)
    addRevenue(quote, log.overflow, LABEL.burnShare, true)
  }

  // Treasury share of collected fees, per Quote Token, less the Harvest Bounty it pays to whoever runs a Fee Harvest.
  const collectedToTreasury: Record<string, bigint> = {}
  for (const log of collectedLogs) {
    const quote = quoteOf[log.token.toLowerCase()]
    // A Launched-Token side split in kind (before Fee Harvests) has no price: only the Quote Token side counts.
    if (!QUOTES.includes(quote) || log.asset.toLowerCase() !== quote) continue
    add(dailyFees, quote, log.fee, LABEL.graduatedPoolFees)
    addRevenue(quote, log.toBuyback, LABEL.burnShare, true)
    collectedToTreasury[quote] = (collectedToTreasury[quote] ?? 0n) + BigInt(log.toTreasury) + BigInt(log.toKnights)
    add(dailySupplySideRevenue, quote, log.toCreator, LABEL.creatorShare)
    add(dailySupplySideRevenue, quote, log.toReferral, LABEL.referralShare)
    add(dailySupplySideRevenue, quote, log.toLifePool, LABEL.lifePoolShare)
    add(dailySupplySideRevenue, quote, log.toLp, LABEL.lpShare)
  }
  for (const log of harvests) {
    const quote = quoteOf[log.token.toLowerCase()]
    if (!QUOTES.includes(quote)) continue
    const bounty = BigInt(log.bounty)
    collectedToTreasury[quote] = (collectedToTreasury[quote] ?? 0n) - bounty
    add(dailySupplySideRevenue, quote, bounty, LABEL.harvestBounty)
  }
  for (const [quote, amount] of Object.entries(collectedToTreasury)) {
    if (amount > 0n) addRevenue(quote, amount, LABEL.treasuryShare, false)
  }

  // The launch fee is always paid in $OFT and goes 100% to the Treasury.
  for (const log of launchFees) {
    add(dailyFees, OFT, log.amount, LABEL.launchFees)
    addRevenue(OFT, log.amount, LABEL.launchFeesToTreasury, false)
  }

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailyProtocolRevenue,
    dailyHoldersRevenue,
    dailySupplySideRevenue,
  }
}

const methodology = {
  Volume: 'Quote Token side ($OFT or DAI) of every buy and sell on an oft.fun bonding curve (gross of fees on buys, net on sells), plus every swap after Graduation in the RocketSwap V3 pool where oft.fun locks the token\'s liquidity. That pool volume is also counted by RocketSwap V3.',
  Fees: 'A 1% fee on every bonding-curve buy and sell, an anti-sniper surcharge on buys in the first two minutes after launch (from 50% decaying to the 1% fee), the fixed launch fee paid in $OFT for every new token, and the 1% RocketSwap V3 fees collected by oft.fun\'s locked Graduated Pool positions.',
  UserFees: 'Traders pay the 1% bonding-curve fee, the anti-sniper surcharge and the 1% Graduated Pool fee; token creators pay the launch fee.',
  Revenue: 'The Burn share and the Treasury share of bonding-curve and collected Graduated Pool fees, plus the launch fee.',
  ProtocolRevenue: 'The Treasury share of bonding-curve and collected Graduated Pool fees, less Harvest Bounties (including referral shares no Referrer earned and, since R13, the Burn share of non-$OFT tokens), plus the launch fee.',
  HoldersRevenue: 'The Burn share of bonding-curve and collected Graduated Pool fees, which burns $OFT. Before R13 the Burn share of DAI tokens was converted to $OFT and burned too.',
  SupplySideRevenue: 'The Creator, Referral, Life Pool and LP shares of bonding-curve and collected Graduated Pool fees, the anti-sniper surcharge kept by the token\'s Life Pool, and Harvest Bounties.',
}

const FEES_BREAKDOWN = {
  [LABEL.tradingFees]: '1% fee on the Quote Token side of every bonding-curve buy and sell.',
  [LABEL.antiSniperFees]: 'Extra fee above 1% on buys in the first two minutes after a launch, starting at 50% and decaying to 1%.',
  [LABEL.launchFees]: 'Fixed fee in $OFT paid for every token launch.',
  [LABEL.graduatedPoolFees]: 'RocketSwap V3 1% pool fees collected by oft.fun\'s locked Graduated Pool positions, in the Quote Token (the Launched-Token side once a Fee Harvest sells it).',
}
const BURN_SHARE = 'Burn share of curve and collected Graduated Pool fees (10%, plus creator shares no one is paid), which burns $OFT.'
const TREASURY_SHARE = 'Treasury share of curve and collected Graduated Pool fees (35%, plus unpaid referral shares and, since R13, the Burn share of non-$OFT tokens), less Harvest Bounties.'

const breakdownMethodology = {
  Fees: FEES_BREAKDOWN,
  UserFees: FEES_BREAKDOWN,
  Revenue: {
    [LABEL.burnShare]: BURN_SHARE,
    [LABEL.treasuryShare]: TREASURY_SHARE,
    [LABEL.launchFeesToTreasury]: 'Launch fees, kept by the Treasury.',
  },
  ProtocolRevenue: {
    [LABEL.treasuryShare]: TREASURY_SHARE,
    [LABEL.launchFeesToTreasury]: 'Launch fees, kept by the Treasury.',
  },
  HoldersRevenue: {
    [LABEL.burnShare]: BURN_SHARE,
  },
  SupplySideRevenue: {
    [LABEL.creatorShare]: '20% of curve and collected Graduated Pool fees, paid to the token creator.',
    [LABEL.referralShare]: '10% of curve fees, paid to Referrers on referred trades, and of collected Graduated Pool fees, added to the token\'s Referral Reserve.',
    [LABEL.lifePoolShare]: '20% of curve and collected Graduated Pool fees and the anti-sniper surcharge, added to the token\'s Life Pool that funds its rescue.',
    [LABEL.lpShare]: '5% of curve fees, added to the token\'s liquidity at Graduation, and of collected Graduated Pool fees, compounded back into the locked position.',
    [LABEL.harvestBounty]: 'Share of a Fee Harvest paid out of the Treasury share to whoever runs it.',
  },
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  doublecounted: true, // Graduated Pool volume and fees are also counted by RocketSwap V3
  fetch,
  chains: [CHAIN.ANUBI],
  start: '2026-12-18',
  methodology,
  breakdownMethodology,
}

export default adapter
