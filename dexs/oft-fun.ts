import ADDRESSES from '../helpers/coreAssets.json'
import { Balances } from '@defillama/sdk'
import { FetchOptions, SimpleAdapter } from '../adapters/types'
import { CHAIN } from '../helpers/chains'
import { METRIC } from '../helpers/metrics'

// Contracts: https://oft.fun/transparency and https://oft.fun/docs/integration
const LAUNCHER = '0x050aCFbaeb27c4101f38A1e662782b58fE1be6A5'
const HOOK = '0x4f6F8C83C1b238e58299777CE7E55eeF4e3A6aeC'
const FEE_ROUTER = '0x0FaA70c076c11E2C137692269A876EdF57030986'
const FEE_HARVESTER = '0x92c74EEF8dFcff3d3d9194c045a6b575E5551599'
const LIFE_POOL = '0x1bDa44F8EB752a62ebd896Df6469206E3F0FEA28'
const OFT_DAI_PAIR = '0x5d064ebe2d7f46a11f4e238b75cb9588eb8120b1'
const OFT = '0x90ba17416946622b37a833580aaebb2512558858'
const DAI = ADDRESSES.anubi.DAI
const QUOTES = [OFT, DAI]

// First DefiLlama OFT price (2026-12-26 08:23 UTC); earlier OFT amounts are converted to DAI at the OFT/DAI pair reserves
const OFT_PRICE_START = 1798273387
// Only DAI buyback and burn (2026-12-22 06:29 UTC, tx 0x1cb140a1fd8271b47a4e74f9d6d5f17e44c6dc0ac4fce7fc817d9453373c7b8b); later DAI goes to the treasury
const LAST_DAI_BURN = 1797920969
// Life Pool credit sources: 0 = fee share, 1 = anti-sniper fee. 2 = unclaimed creator earnings, already counted as Creator Share
const FEE_CREDIT_SOURCES = [0, 1]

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

const EVENTS = {
  trade: 'event Trade(address indexed token, address indexed trader, uint256 quoteIn, uint256 quoteOut, uint256 tokensIn, uint256 tokensOut, uint256 fee, uint256 raised)',
  curveFee: 'event FeeDistributed(address indexed token, address indexed trader, address indexed referrer, uint256 fee, uint256 toBuyback, uint256 toLifePool, uint256 toCreator, uint256 toReferral, uint256 toLp, uint256 toKnights, uint256 toTreasury)',
  poolFee: 'event CollectedFeeDistributed(address indexed token, address indexed asset, uint256 fee, uint256 toBuyback, uint256 toLifePool, uint256 toCreator, uint256 toReferral, uint256 toLp, uint256 toKnights, uint256 toTreasury)',
  surcharge: 'event SurchargeCredited(address indexed token, uint256 amount, uint256 kept, uint256 overflow)',
  launchFee: 'event LaunchFee(address indexed token, uint256 amount)',
  lifePoolCredit: 'event Credited(address indexed token, uint8 src, uint256 kept, uint256 overflow)',
  harvest: 'event Harvested(address indexed token, address indexed caller, uint256 quoteCollected, uint256 tokensSold, uint256 quoteFromSale, uint256 bounty, bool due)',
}

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances()
  const dailyFees = options.createBalances()
  const dailyRevenue = options.createBalances()
  const dailyProtocolRevenue = options.createBalances()
  const dailyHoldersRevenue = options.createBalances()
  const dailySupplySideRevenue = options.createBalances()

  const [trades, curveFees, poolFees, surcharges, launchFees, lifePoolCredits, harvests] = await Promise.all([
    options.getLogs({ target: HOOK, eventAbi: EVENTS.trade }),
    options.getLogs({ target: FEE_ROUTER, eventAbi: EVENTS.curveFee }),
    options.getLogs({ target: FEE_ROUTER, eventAbi: EVENTS.poolFee }),
    options.getLogs({ target: FEE_ROUTER, eventAbi: EVENTS.surcharge }),
    options.getLogs({ target: FEE_ROUTER, eventAbi: EVENTS.launchFee }),
    options.getLogs({ target: LIFE_POOL, eventAbi: EVENTS.lifePoolCredit }),
    options.getLogs({ target: FEE_HARVESTER, eventAbi: EVENTS.harvest }),
  ])

  const tokens = [...new Set<string>([...trades, ...curveFees, ...poolFees, ...surcharges, ...lifePoolCredits, ...harvests].map((log) => log.token))]
  const quotes = await options.api.multiCall({ target: LAUNCHER, abi: 'function quoteOf(address) view returns (address)', calls: tokens })
  const quoteOf = Object.fromEntries(tokens.map((token, i) => [token, quotes[i].toLowerCase()]))
  const isTracked = (log: any) => QUOTES.includes(quoteOf[log.token])

  const reserves = options.endTimestamp < OFT_PRICE_START
    ? await options.api.call({ target: OFT_DAI_PAIR, abi: 'function getReserves() view returns (uint112 dai, uint112 oft, uint32 updatedAt)' })
    : undefined

  const add = (balances: Balances, quote: string, amount: bigint, label?: string) => {
    if (quote === OFT && reserves) balances.add(DAI, amount * BigInt(reserves.dai) / BigInt(reserves.oft), label)
    else balances.add(quote, amount, label)
  }
  const addTreasuryShare = (quote: string, amount: bigint, label = LABEL.treasuryShare) => {
    add(dailyRevenue, quote, amount, label)
    add(dailyProtocolRevenue, quote, amount, label)
  }
  const addBurnShare = (quote: string, amount: bigint) => {
    if (quote === DAI && options.startTimestamp >= LAST_DAI_BURN) return addTreasuryShare(quote, amount)
    add(dailyRevenue, quote, amount, LABEL.burnShare)
    add(dailyHoldersRevenue, quote, amount, LABEL.burnShare)
  }
  const addSplitFee = (log: any, label: string) => {
    const quote = quoteOf[log.token]
    add(dailyFees, quote, log.fee, label)
    addBurnShare(quote, log.toBuyback)
    addTreasuryShare(quote, log.toTreasury)
    add(dailySupplySideRevenue, quote, log.toCreator, LABEL.creatorShare)
    add(dailySupplySideRevenue, quote, log.toReferral, LABEL.referralShare)
    add(dailySupplySideRevenue, quote, log.toLifePool, LABEL.lifePoolShare)
    add(dailySupplySideRevenue, quote, log.toLp, LABEL.lpShare)
  }

  // Trades by the launcher are rescue buys paid for by a token's Life Pool
  trades.filter((log) => isTracked(log) && log.trader !== LAUNCHER).forEach((log) => {
    add(dailyVolume, quoteOf[log.token], log.quoteIn > 0n ? log.quoteIn : log.quoteOut + log.fee)
  })

  curveFees.filter(isTracked).forEach((log) => addSplitFee(log, LABEL.tradingFees))
  poolFees.filter(isTracked).forEach((log) => addSplitFee(log, LABEL.graduatedPoolFees))

  surcharges.filter(isTracked).forEach((log) => {
    add(dailyFees, quoteOf[log.token], log.amount, LABEL.antiSniperFees)
    add(dailySupplySideRevenue, quoteOf[log.token], log.amount, LABEL.lifePoolShare)
  })

  launchFees.forEach((log) => {
    add(dailyFees, OFT, log.amount, LABEL.launchFees)
    addTreasuryShare(OFT, log.amount, LABEL.launchFeesToTreasury)
  })

  // Life Pool credits above the pool's cap go to the burn share
  lifePoolCredits.filter((log) => isTracked(log) && FEE_CREDIT_SOURCES.includes(Number(log.src))).forEach((log) => {
    add(dailySupplySideRevenue, quoteOf[log.token], -BigInt(log.overflow), LABEL.lifePoolShare)
    addBurnShare(quoteOf[log.token], log.overflow)
  })

  harvests.filter(isTracked).forEach((log) => {
    addTreasuryShare(quoteOf[log.token], -BigInt(log.bounty))
    add(dailySupplySideRevenue, quoteOf[log.token], log.bounty, LABEL.harvestBounty)
  })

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
  Volume: 'OFT or DAI value of every buy and sell on oft.fun bonding curves, including fees. Excludes trading after a token moves to RocketSwap V3, rescue buys made by the protocol, and tokens traded against a test token.',
  Fees: 'The 1% fee on bonding curve trades, the extra anti-sniper fee on buys in the first two minutes after a launch, the fixed OFT fee for launching a token, and the 1% RocketSwap V3 pool fees earned by the liquidity oft.fun locks when a token leaves its curve. Pool fees are counted when they are collected.',
  UserFees: 'Traders pay the 1% bonding curve fee, the anti-sniper fee and the 1% RocketSwap V3 pool fee. Token creators pay the launch fee.',
  Revenue: 'The treasury and burn shares of bonding curve and pool fees, plus all launch fees.',
  ProtocolRevenue: 'The treasury share of bonding curve and pool fees after the bounty paid for collecting pool fees, plus all launch fees. Since 22 December 2026 it includes the burn share of tokens traded against DAI.',
  HoldersRevenue: 'The share of bonding curve and pool fees used to burn OFT. It covers tokens traded against OFT and, until 22 December 2026, tokens traded against DAI.',
  SupplySideRevenue: 'The shares of bonding curve and pool fees paid to token creators, referrers, liquidity and each token\'s Life Pool (its rescue fund), plus the anti-sniper fee, which goes to the Life Pool, and the bounty paid for collecting pool fees.',
}

const FEES_BREAKDOWN = {
  [LABEL.tradingFees]: '1% fee on every bonding curve buy and sell.',
  [LABEL.antiSniperFees]: 'Extra fee on buys in the first two minutes after a launch, starting at 50% and falling to the normal 1%.',
  [LABEL.launchFees]: 'Fixed OFT fee paid to launch a token.',
  [LABEL.graduatedPoolFees]: '1% RocketSwap V3 pool fees collected from the liquidity oft.fun locks when a token leaves its bonding curve.',
}
const BURN_SHARE = '10% of bonding curve and pool fees, plus creator and Life Pool shares that are redirected to the burn, used to burn OFT.'
const TREASURY_SHARE = '35% of bonding curve and pool fees, plus unpaid referral shares and the burn share of tokens traded against DAI since 22 December 2026, less the bounty paid for collecting pool fees.'
const LAUNCH_FEES_TO_TREASURY = 'All launch fees go to the treasury.'

const breakdownMethodology = {
  Fees: FEES_BREAKDOWN,
  UserFees: FEES_BREAKDOWN,
  Revenue: {
    [LABEL.burnShare]: BURN_SHARE,
    [LABEL.treasuryShare]: TREASURY_SHARE,
    [LABEL.launchFeesToTreasury]: LAUNCH_FEES_TO_TREASURY,
  },
  ProtocolRevenue: {
    [LABEL.treasuryShare]: TREASURY_SHARE,
    [LABEL.launchFeesToTreasury]: LAUNCH_FEES_TO_TREASURY,
  },
  HoldersRevenue: {
    [LABEL.burnShare]: BURN_SHARE,
  },
  SupplySideRevenue: {
    [LABEL.creatorShare]: '20% of bonding curve and pool fees, paid to the token creator.',
    [LABEL.referralShare]: 'Up to 10% of bonding curve and pool fees, paid to referrers.',
    [LABEL.lifePoolShare]: '20% of bonding curve and pool fees and the anti-sniper fee, kept in the token\'s rescue fund. Excludes amounts above the fund\'s former cap, which were redirected to the burn share.',
    [LABEL.lpShare]: '5% of bonding curve and pool fees, added to the token\'s liquidity.',
    [LABEL.harvestBounty]: '0.5% of collected pool fees, paid to whoever triggers the collection.',
  },
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ANUBI],
  start: '2026-12-18',
  methodology,
  breakdownMethodology,
}

export default adapter
