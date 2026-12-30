import ADDRESSES from '../helpers/coreAssets.json'
import { Balances } from '@defillama/sdk'
import { FetchOptions, SimpleAdapter } from '../adapters/types'
import { CHAIN } from '../helpers/chains'
import { METRIC } from '../helpers/metrics'

// oft.fun: meme-token launchpad on Anubis. Every Launched Token trades against its Quote Token ($OFT or DAI)
// on a bonding curve (a Uniswap v4 pool under the OftHook) until it graduates into RocketSwap V3.
const LAUNCHER = '0x050aCFbaeb27c4101f38A1e662782b58fE1be6A5'
const HOOK = '0x4f6F8C83C1b238e58299777CE7E55eeF4e3A6aeC'
const FEE_ROUTER = '0x0FaA70c076c11E2C137692269A876EdF57030986'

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
  antiSniperFees: 'Anti-Sniper Fees',
  launchFees: 'Launch Fees',
  burnShare: 'Burn Share',
  treasuryShare: 'Treasury Share',
  launchFeesToTreasury: 'Launch Fees To Treasury',
  creatorShare: 'Creator Share',
  referralShare: 'Referral Share',
  lifePoolShare: 'Life Pool Share',
  lpShare: 'LP Share',
}

const TRADE_EVENT = 'event Trade(address indexed token, address indexed trader, uint256 quoteIn, uint256 quoteOut, uint256 tokensIn, uint256 tokensOut, uint256 fee, uint256 raised)'
// `toBuyback` is the Burn share: $OFT is burned. Since R13 the contract reports a non-$OFT Burn share as `toTreasury`;
// before R13 a DAI Burn share was converted to $OFT and burned.
const FEE_DISTRIBUTED_EVENT = 'event FeeDistributed(address indexed token, address indexed trader, address indexed referrer, uint256 fee, uint256 toBuyback, uint256 toLifePool, uint256 toCreator, uint256 toReferral, uint256 toLp, uint256 toKnights, uint256 toTreasury)'
// Anti-sniper surcharge on early buys: `kept` goes to the token's Life Pool, `overflow` above the (pre-R13) cap to the Burn share.
const SURCHARGE_CREDITED_EVENT = 'event SurchargeCredited(address indexed token, uint256 amount, uint256 kept, uint256 overflow)'
const LAUNCH_FEE_EVENT = 'event LaunchFee(address indexed token, uint256 amount)'

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances()
  const dailyFees = options.createBalances()
  const dailyRevenue = options.createBalances()
  const dailyProtocolRevenue = options.createBalances()
  const dailyHoldersRevenue = options.createBalances()
  const dailySupplySideRevenue = options.createBalances()

  const [trades, feeLogs, surcharges, launchFees] = await Promise.all([
    options.getLogs({ target: HOOK, eventAbi: TRADE_EVENT }),
    options.getLogs({ target: FEE_ROUTER, eventAbi: FEE_DISTRIBUTED_EVENT }),
    options.getLogs({ target: FEE_ROUTER, eventAbi: SURCHARGE_CREDITED_EVENT }),
    options.getLogs({ target: FEE_ROUTER, eventAbi: LAUNCH_FEE_EVENT }),
  ])

  const tokens = [...new Set([...trades, ...feeLogs, ...surcharges].map((log) => log.token.toLowerCase()))]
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
  Volume: 'Quote Token side ($OFT or DAI) of every buy and sell on an oft.fun bonding curve, gross of fees on buys and net of fees on sells. Trading after a token graduates to RocketSwap V3 is not counted.',
  Fees: 'A 1% fee on every bonding-curve buy and sell, an anti-sniper surcharge on buys in the first two minutes after launch (from 50% decaying to the 1% fee), and the fixed launch fee paid in $OFT for every new token.',
  UserFees: 'Traders pay the 1% bonding-curve fee and the anti-sniper surcharge; token creators pay the launch fee.',
  Revenue: 'The Burn share and the Treasury share of the bonding-curve fee, plus the launch fee.',
  ProtocolRevenue: 'The Treasury share of the bonding-curve fee (including referral shares no Referrer earned and, since R13, the Burn share of non-$OFT tokens), plus the launch fee.',
  HoldersRevenue: 'The Burn share of the bonding-curve fee, which burns $OFT. Before R13 the Burn share of DAI tokens was converted to $OFT and burned too.',
  SupplySideRevenue: 'The Creator, Referral, Life Pool and LP shares of the bonding-curve fee, plus the anti-sniper surcharge kept by the token\'s Life Pool.',
}

const breakdownMethodology = {
  Fees: {
    [LABEL.tradingFees]: '1% fee on the Quote Token side of every bonding-curve buy and sell.',
    [LABEL.antiSniperFees]: 'Extra fee above 1% on buys in the first two minutes after a launch, starting at 50% and decaying to 1%.',
    [LABEL.launchFees]: 'Fixed fee in $OFT paid for every token launch.',
  },
  UserFees: {
    [LABEL.tradingFees]: '1% fee on the Quote Token side of every bonding-curve buy and sell.',
    [LABEL.antiSniperFees]: 'Extra fee above 1% on buys in the first two minutes after a launch, starting at 50% and decaying to 1%.',
    [LABEL.launchFees]: 'Fixed fee in $OFT paid for every token launch.',
  },
  Revenue: {
    [LABEL.burnShare]: 'Burn share of the bonding-curve fee (10%, plus creator shares no one is paid), which burns $OFT.',
    [LABEL.treasuryShare]: 'Treasury share of the bonding-curve fee (35%, plus unpaid referral shares and, since R13, the Burn share of non-$OFT tokens).',
    [LABEL.launchFeesToTreasury]: 'Launch fees, kept by the Treasury.',
  },
  ProtocolRevenue: {
    [LABEL.treasuryShare]: 'Treasury share of the bonding-curve fee (35%, plus unpaid referral shares and, since R13, the Burn share of non-$OFT tokens).',
    [LABEL.launchFeesToTreasury]: 'Launch fees, kept by the Treasury.',
  },
  HoldersRevenue: {
    [LABEL.burnShare]: 'Burn share of the bonding-curve fee (10%, plus creator shares no one is paid), which burns $OFT.',
  },
  SupplySideRevenue: {
    [LABEL.creatorShare]: '20% of the bonding-curve fee, paid to the token creator.',
    [LABEL.referralShare]: '10% of the bonding-curve fee, paid to Referrers on referred trades.',
    [LABEL.lifePoolShare]: '20% of the bonding-curve fee and the anti-sniper surcharge, added to the token\'s Life Pool that funds its rescue.',
    [LABEL.lpShare]: '5% of the bonding-curve fee, added to the token\'s liquidity at Graduation.',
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
