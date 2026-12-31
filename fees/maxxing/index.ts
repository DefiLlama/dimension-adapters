import ADDRESSES from "../../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";

// Contracts: https://github.com/maxxingdotad/maxxing-contracts (MarketCore and FeeLedger share one address on every chain)
const MARKET_CORE = '0x723B26DA2e01077f6e6696467E356773951BfbCD'
const FEE_LEDGER = '0x3e69C1Aa6D94D49898Bd8e47AF855B3799717751'

const chainConfig: Record<string, { hook: string; wrappedNative: string; start: string }> = {
  [CHAIN.ROBINHOOD]: { hook: '0xb30Dcc0a6947e355a771E6648186693EC55fe0Cc', wrappedNative: ADDRESSES.robinhood.WETH, start: '2026-12-10' },
  [CHAIN.INK]: { hook: '0x9C044F283492c0d4B6cd9c2D611d98b98A91e0cc', wrappedNative: ADDRESSES.ink.WETH, start: '2026-12-13' },
}

const BUY = 'event Buy(address indexed token, address indexed trader, address indexed referrer, bytes32 marketId, uint256 quoteIn, uint256 tokensOut, uint256 platformFee, uint256 projectFee, uint160 sqrtPriceX96)'
const SELL = 'event Sell(address indexed token, address indexed trader, address indexed referrer, bytes32 marketId, uint256 tokensIn, uint256 quoteOut, uint256 platformFee, uint256 projectFee, uint160 sqrtPriceX96)'
const REFERRALS = 'event ReferralsCredited(address indexed token, address indexed trader, address indexed l1, address l2, address l3, address quote, uint256 amount1, uint256 amount2, uint256 amount3)'
const TRADE_INFO = 'function tradeInfo(address token) view returns (address quote, address adapter, uint16 protocolFeeBps, uint16 projectFeeBps, uint64 launchTimestamp)'

const LABELS = {
  platformToProtocol: 'Trading Fees To Protocol',
  platformToReferrers: 'Trading Fees To Referrers',
  creatorToRecipients: 'Creator Fees To Creators And Coin Holders',
}

const fetch = async (options: FetchOptions) => {
  const { hook, wrappedNative } = chainConfig[options.chain]
  const pricedQuote = (quote: string) => quote === ADDRESSES.null ? wrappedNative : quote
  const dailyFees = options.createBalances()
  const dailyRevenue = options.createBalances()
  const dailySupplySideRevenue = options.createBalances()

  const buys = await options.getLogs({ target: hook, eventAbi: BUY })
  const sells = await options.getLogs({ target: hook, eventAbi: SELL })
  const trades = [...buys, ...sells]
  const tokens = [...new Set(trades.map((t: any) => t.token.toLowerCase()))]
  const tradeInfos = await options.api.multiCall({ abi: TRADE_INFO, target: MARKET_CORE, calls: tokens })
  const quoteOf: Record<string, string> = {}
  tokens.forEach((token, i) => { quoteOf[token] = pricedQuote(tradeInfos[i].quote) })

  for (const t of trades) {
    const quote = quoteOf[t.token.toLowerCase()]
    dailyFees.add(quote, t.platformFee, METRIC.TRADING_FEES)
    dailyFees.add(quote, t.projectFee, METRIC.CREATOR_FEES)
    dailyRevenue.add(quote, t.platformFee, LABELS.platformToProtocol)
    dailySupplySideRevenue.add(quote, t.projectFee, LABELS.creatorToRecipients)
  }

  // FeeLedger pays referrers out of the platform fee
  const referrals = await options.getLogs({ target: FEE_LEDGER, eventAbi: REFERRALS })
  for (const r of referrals) {
    const amount = BigInt(r.amount1) + BigInt(r.amount2) + BigInt(r.amount3)
    dailyRevenue.subtractToken(pricedQuote(r.quote), amount, LABELS.platformToProtocol)
    dailySupplySideRevenue.add(pricedQuote(r.quote), amount, LABELS.platformToReferrers)
  }

  return {
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
    dailySupplySideRevenue,
  }
}

const methodology = {
  Fees: 'Platform fee plus creator fee on every buy and sell of a MAXXING coin, taken in the market\'s quote coin by the MAXXING Uniswap v4 hook.',
  UserFees: 'Platform fee plus creator fee that traders pay on every buy and sell of a MAXXING coin.',
  Revenue: 'The platform fee, minus the share credited to referrers.',
  ProtocolRevenue: 'The platform fee kept by the MAXXING treasury, minus the share credited to referrers.',
  SupplySideRevenue: 'Creator fees, paid to each coin\'s creator or to its holders as the creator chose, plus referrers\' share of the platform fee.',
}

const breakdownMethodology = {
  Fees: {
    [METRIC.TRADING_FEES]: 'MAXXING platform fee on each buy and sell.',
    [METRIC.CREATOR_FEES]: 'Creator fee chosen at launch, on each buy and sell.',
  },
  UserFees: {
    [METRIC.TRADING_FEES]: 'MAXXING platform fee on each buy and sell.',
    [METRIC.CREATOR_FEES]: 'Creator fee chosen at launch, on each buy and sell.',
  },
  Revenue: {
    [LABELS.platformToProtocol]: 'Platform fee kept by the MAXXING treasury after referral payouts.',
  },
  ProtocolRevenue: {
    [LABELS.platformToProtocol]: 'Platform fee kept by the MAXXING treasury after referral payouts.',
  },
  SupplySideRevenue: {
    [LABELS.creatorToRecipients]: 'Creator fees, paid to the coin\'s creator or to its holders.',
    [LABELS.platformToReferrers]: 'Share of the platform fee credited to referrers by FeeLedger (ReferralsCredited).',
  },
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
