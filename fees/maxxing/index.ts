import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";

// MAXXING (https://maxxing.ad): a token launchpad on Uniswap v4. Every market trades through one MAXXING hook per chain, which
// takes two fees in the market's quote coin (native coin or a stablecoin) on each buy and sell and emits Buy / Sell with both:
// - platformFee: MAXXING's fee. FeeLedger may pass a share of it to referrers (ReferralsCredited); the rest goes to the treasury.
// - projectFee: the creator fee chosen at launch, paid to the creator or to the coin's holders, as the creator set it.
// The pools themselves charge no LP fee (PoolKey fee = 0), so these two fees are all a trader pays.
// Contracts: https://github.com/maxxingdotad/maxxing-contracts

const MARKET_CORE = '0x723B26DA2e01077f6e6696467E356773951BfbCD' // same address on every chain
const FEE_LEDGER = '0x3e69C1Aa6D94D49898Bd8e47AF855B3799717751' // same address on every chain

// MaxxingHook per chain (its address encodes the hook flags, so it differs by chain). All deployed on 2026-12-08.
export const chainConfig: Record<string, { hook: string; start: string }> = {
  [CHAIN.ETHEREUM]: { hook: '0x1755e76e8af77A6007Ab03946fDc1759f79e60Cc', start: '2026-12-08' },
  [CHAIN.BSC]: { hook: '0x68106A9609C8A8A87c2F7FDc42Ac94027E8Fe0cc', start: '2026-12-08' },
  [CHAIN.POLYGON]: { hook: '0x7F1f39270383585dFF92BaE69D2Fa6660FB460cc', start: '2026-12-08' },
  [CHAIN.MONAD]: { hook: '0x2cA1F3342290874bAeCd73E4AAB8674E216Ba0Cc', start: '2026-12-08' },
  [CHAIN.WC]: { hook: '0xE08D61aEE37148467F32Ac7891e1dC9600F7e0cc', start: '2026-12-08' },
  [CHAIN.HYPERLIQUID]: { hook: '0xcad51d726A6EfD72f5d48A30A6b2FC84008720cc', start: '2026-12-08' },
  [CHAIN.ROBINHOOD]: { hook: '0xb30Dcc0a6947e355a771E6648186693EC55fe0Cc', start: '2026-12-08' },
  [CHAIN.ARC]: { hook: '0xb30Dcc0a6947e355a771E6648186693EC55fe0Cc', start: '2026-12-08' },
  [CHAIN.BASE]: { hook: '0x8793638bA535f299b5d19e876BC652a2e08cE0cC', start: '2026-12-08' },
  [CHAIN.AVAX]: { hook: '0x02Fd27E0DE2a6F0F26d5C5aB7Fdc2295F44E20cc', start: '2026-12-08' },
  [CHAIN.INK]: { hook: '0x9C044F283492c0d4B6cd9c2D611d98b98A91e0cc', start: '2026-12-08' },
  [CHAIN.ELYSIUM]: { hook: '0x07c98b570d672A7323DaB7AE3e4F4EC5Db67a0cc', start: '2026-12-08' },
}

const BUY = 'event Buy(address indexed token, address indexed trader, address indexed referrer, bytes32 marketId, uint256 quoteIn, uint256 tokensOut, uint256 platformFee, uint256 projectFee, uint160 sqrtPriceX96)'
const SELL = 'event Sell(address indexed token, address indexed trader, address indexed referrer, bytes32 marketId, uint256 tokensIn, uint256 quoteOut, uint256 platformFee, uint256 projectFee, uint160 sqrtPriceX96)'
const REFERRALS = 'event ReferralsCredited(address indexed token, address indexed trader, address indexed l1, address l2, address l3, address quote, uint256 amount1, uint256 amount2, uint256 amount3)'
const TRADE_INFO = 'function tradeInfo(address token) view returns (address quote, address adapter, uint16 protocolFeeBps, uint16 projectFeeBps, uint64 launchTimestamp)'

export type Trade = { quote: string; volume: bigint; platformFee: bigint; projectFee: bigint }

// Every MAXXING trade in the window, in its market's quote coin (address zero = the chain's native coin).
export async function getTrades(options: FetchOptions): Promise<Trade[]> {
  const { hook } = chainConfig[options.chain]
  const buys = await options.getLogs({ target: hook, eventAbi: BUY })
  const sells = await options.getLogs({ target: hook, eventAbi: SELL })
  const raw = [
    ...buys.map((l: any) => ({ token: l.token, volume: l.quoteIn, platformFee: l.platformFee, projectFee: l.projectFee })),
    ...sells.map((l: any) => ({ token: l.token, volume: l.quoteOut, platformFee: l.platformFee, projectFee: l.projectFee })),
  ]
  const tokens = [...new Set(raw.map((t) => t.token.toLowerCase()))]
  const infos = await options.api.multiCall({ abi: TRADE_INFO, target: MARKET_CORE, calls: tokens })
  const quoteOf: Record<string, string> = {}
  tokens.forEach((t, i) => { quoteOf[t] = infos[i].quote })
  return raw.map((t) => ({ quote: quoteOf[t.token.toLowerCase()], volume: BigInt(t.volume), platformFee: BigInt(t.platformFee), projectFee: BigInt(t.projectFee) }))
}

const LABELS = {
  platformToProtocol: 'Trading Fees To Protocol',
  platformToReferrers: 'Trading Fees To Referrers',
  creatorToRecipients: 'Creator Fees To Creators And Coin Holders',
}

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances()
  const dailyRevenue = options.createBalances()
  const dailySupplySideRevenue = options.createBalances()

  for (const t of await getTrades(options)) {
    dailyFees.add(t.quote, t.platformFee, METRIC.TRADING_FEES)
    dailyFees.add(t.quote, t.projectFee, METRIC.CREATOR_FEES)
    dailyRevenue.add(t.quote, t.platformFee, LABELS.platformToProtocol)
    dailySupplySideRevenue.add(t.quote, t.projectFee, LABELS.creatorToRecipients)
  }

  // Referrers' share of the platform fee: credited by FeeLedger in the same trade, in the same quote coin.
  const referrals = await options.getLogs({ target: FEE_LEDGER, eventAbi: REFERRALS })
  for (const r of referrals) {
    const amount = BigInt(r.amount1) + BigInt(r.amount2) + BigInt(r.amount3)
    dailyRevenue.subtractToken(r.quote, amount, LABELS.platformToProtocol)
    dailySupplySideRevenue.add(r.quote, amount, LABELS.platformToReferrers)
  }

  return { dailyFees, dailyUserFees: dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue, dailySupplySideRevenue }
}

const methodology = {
  Fees: 'Platform fee plus creator fee on every buy and sell of a MAXXING coin, taken in the market\'s quote coin by the MAXXING Uniswap v4 hook.',
  UserFees: 'Traders pay all fees.',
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
