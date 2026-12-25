import * as sdk from '@defillama/sdk'
import ADDRESSES from '../helpers/coreAssets.json'
import { FetchOptions, SimpleAdapter } from '../adapters/types'
import { CHAIN } from '../helpers/chains'
import { METRIC } from '../helpers/metrics'

const USDG = ADDRESSES.robinhood.USDG

// takes a USDG fee on every G-Fund pool swap, on top of the Uniswap v4 LP fee, and splits it in the same tx (TaxSplit)
const FUND_POOL_HOOK = '0x71b971dAbD4c91b3ED84E5e35d6237d5ef8550CC'

// vaults from https://goldsteingroup.mintlify.app/reference/contracts
// poolId = keccak(PoolKey{ sorted(vault, USDG), fee 0x800000, tickSpacing 60, FUND_POOL_HOOK })
const FUNDS = [
  { vault: '0x0a4Be7073bc336e451082502D768E8D644CA780c', poolId: '0xca9668280f36d33e1f2d4718d7d90a3cbcb84dec9a5959af16a98a9616a2fdeb' }, // gAIX
  { vault: '0x5BE5B092ad0D1f0C81f394F0E00086196115779c', poolId: '0x34ed7ad6ea9677fe43435ece8802d14c252f1eac613f15dceaf16ea732846989' }, // gHOOD
  { vault: '0x6097C97446606F4D916286F73D381D032cDE7757', poolId: '0x3d560f3ffc8710faf8d17de7604d1ea9ca51fce8a000d284343f69f14e8794a0' }, // gsHOOD
  { vault: '0x6625D7704133CdF07dB1E01c3B597eBC8348E356', poolId: '0xb8b330e4881f83e81211a947feabedf75418822e5cd5e1c76ca866be38d2c1b1' }, // gHOOD3x
  { vault: '0x241f864c87236C2AbaF87e9567F1f020362390b7', poolId: '0x4f348b08b5da3cfafd1501f80e98e51abddf5c601df2b9267ee28c894896565c' }, // gsAIX
  { vault: '0x8c1d676da94B2e46A9320FDbd67b41F9f941b2d5', poolId: '0x330d9bab5dc6ae74552ece3340360f2aa13b21815c46f737a693f41bb002ee35' }, // gAI3x
]
const FUND_VAULTS = FUNDS.map(f => f.vault)
const FUND_POOL_IDS = new Set(FUNDS.map(f => f.poolId))

// Goldstein's own Morpho Blue deployment (not the instance in fees/morpho); every market has fee 0.
// Loan token: USDG, or a fund's shares (interest valued at NAV through the fund's convertToAssets)
const LENDING_CORE = '0x05B8818B45c6cF2b66C5b4E92fBE2D62a8E53bF4'
const MARKETS: Record<string, string> = {
  '0xb19f2319f657bf75ab4cc7978680eb8e35d7372b0387d14caa11b7f9b7efa703': USDG, // gUSDG lends USDG to the first gHOOD3x engine (exiting, kept for history)
  '0x17b9f996d00999a10e28ef0164d7eefaebe5e33d9ed090d73494915cce6c3744': USDG, // gUSDG lends USDG to the gHOOD3x engine
  '0xe58fea5d830493ac98e62fc89bc60145ca00a6fc690623d3a03b4fd365e31021': USDG, // gUSDG lent USDG to the first gAI3x engine (kept for history)
  '0x7046c2374f809333d3a3551cf3ec7acbb021d95f38afc8f8c8af2bcf249cf611': USDG, // gUSDG lends USDG to the gAI3x engine
  '0xcbbc40c5fc11c290fbf4e2026ea895eb65285f2df18c2e679ce8b195931b1227': '0x5BE5B092ad0D1f0C81f394F0E00086196115779c', // gHOOD lent to the gsHOOD engine
  '0x6abf09f22023264ebbce9cd6bc9d71dec639487354b236e6188df3d5840c302c': '0x0a4Be7073bc336e451082502D768E8D644CA780c', // gAIX lent to the gsAIX engine
}

const BUYBACK_KEEPER = '0x93D36ab16D3aBe1410FA8c5b5bd79AD7825ed79e' // GldstnBuyback: buys GLDSTN with USDG the Treasury sweeps to it

const ABI = {
  taxSplit: 'event TaxSplit(bytes32 indexed id, uint256 toDistributors, uint256 toCreator, uint256 toFund, uint256 toTreasury)',
  forwardedToTreasury: 'event RewardForwardedToTreasury(address indexed token, uint256 amount, address indexed treasury)',
  creationFeePaid: 'event CreationFeePaid(uint256 indexed round, uint256 indexed seatId, address treasury, uint256 fee)',
  loadPaid: 'event LoadPaid(uint256 indexed round, uint256 indexed seatId, address to, uint256 amount)',
  redemptionFeeRetained: 'event RedemptionFeeRetained(address indexed holder, uint256 feeShares)',
  accrueInterest: 'event AccrueInterest(bytes32 indexed id, uint256 prevBorrowRate, uint256 interest, uint256 feeShares)',
  bought: 'event Bought(uint256 usdgIn, uint256 gldstnOut, int24 averageTick, int24 limitTick, int24 tickBefore, int24 tickAfter)',
}

const LABEL = {
  hookFees: 'Fund Pool Hook Fees',
  hookToSeats: 'Hook Fees To Seat Holders',
  hookToTreasury: 'Hook Fees To Treasury',
  hookToFund: 'Hook Fees To Fund Holders',
  hookToCreator: 'Hook Fees To Fund Creators',
  mintFeeToTreasury: 'Mint Fees To Treasury',
  loadToSeats: 'Seat Link Commissions',
  redeemFeeToFund: 'Redemption Fees To Fund Holders',
  interestToLenders: 'Borrow Interest To Lenders',
}

const CONVERT_TO_ASSETS = 'function convertToAssets(uint256 shares) view returns (uint256)'

async function sharesToUsdg(options: FetchOptions, sharesByVault: Record<string, bigint>): Promise<bigint> {
  const vaults = Object.keys(sharesByVault).filter(v => sharesByVault[v] > 0n)
  if (!vaults.length) return 0n
  const assets = await options.api.multiCall({
    abi: CONVERT_TO_ASSETS,
    calls: vaults.map(v => ({ target: v, params: [sharesByVault[v].toString()] })),
  })
  return assets.reduce((sum: bigint, a: any) => sum + BigInt(a), 0n)
}

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances()
  const dailyUserFees = options.createBalances()
  const dailyRevenue = options.createBalances()
  const dailySupplySideRevenue = options.createBalances()
  const dailyProtocolRevenue = options.createBalances()
  const dailyHoldersRevenue = options.createBalances()

  const splits = await options.getLogs({ target: FUND_POOL_HOOK, eventAbi: ABI.taxSplit })
  for (const s of splits) {
    if (!FUND_POOL_IDS.has(String(s.id).toLowerCase())) continue
    const fee = BigInt(s.toDistributors) + BigInt(s.toCreator) + BigInt(s.toFund) + BigInt(s.toTreasury)
    dailyFees.add(USDG, fee, LABEL.hookFees)
    dailyUserFees.add(USDG, fee, LABEL.hookFees)
    dailySupplySideRevenue.add(USDG, s.toDistributors, LABEL.hookToSeats)
    dailySupplySideRevenue.add(USDG, s.toCreator, LABEL.hookToCreator)
    dailySupplySideRevenue.add(USDG, s.toFund, LABEL.hookToFund)
    dailyRevenue.add(USDG, s.toTreasury, LABEL.hookToTreasury)
    dailyProtocolRevenue.add(USDG, s.toTreasury, LABEL.hookToTreasury)
  }

  // a fund launched after the window has no FeeShare yet
  const feeShares = (await options.api.multiCall({ abi: 'address:feeShare', calls: FUND_VAULTS, permitFailure: true })).filter(Boolean)
  const forwarded = await options.getLogs({ targets: feeShares, eventAbi: ABI.forwardedToTreasury })
  for (const f of forwarded) {
    if (f.token.toLowerCase() !== USDG.toLowerCase()) continue
    dailySupplySideRevenue.subtractToken(USDG, f.amount, LABEL.hookToSeats)
    dailyRevenue.add(USDG, f.amount, LABEL.hookToTreasury)
    dailyProtocolRevenue.add(USDG, f.amount, LABEL.hookToTreasury)
  }

  const creationFees = await options.getLogs({ targets: FUND_VAULTS, eventAbi: ABI.creationFeePaid })
  for (const l of creationFees) {
    dailyFees.add(USDG, l.fee, METRIC.MINT_REDEEM_FEES)
    dailyUserFees.add(USDG, l.fee, METRIC.MINT_REDEEM_FEES)
    dailyRevenue.add(USDG, l.fee, LABEL.mintFeeToTreasury)
    dailyProtocolRevenue.add(USDG, l.fee, LABEL.mintFeeToTreasury)
  }

  const loads = await options.getLogs({ targets: FUND_VAULTS, eventAbi: ABI.loadPaid })
  for (const l of loads) {
    dailyFees.add(USDG, l.amount, METRIC.MINT_REDEEM_FEES)
    dailyUserFees.add(USDG, l.amount, METRIC.MINT_REDEEM_FEES)
    dailySupplySideRevenue.add(USDG, l.amount, LABEL.loadToSeats)
  }

  // valued at NAV in the redemption's own block: a leveraged fund's NAV read can be far off for hours
  const redemptionFees = await options.getLogs({ targets: FUND_VAULTS, eventAbi: ABI.redemptionFeeRetained, onlyArgs: false, flatten: false })
  const redemptionFeeValues = await Promise.all(redemptionFees.flatMap((logs: any[], i: number) => logs.map(l =>
    sdk.api2.abi.call({ chain: options.chain, target: FUND_VAULTS[i], abi: CONVERT_TO_ASSETS, params: [l.args.feeShares.toString()], block: l.blockNumber })
  )))
  const redemptionFeeUsdg = redemptionFeeValues.reduce((sum: bigint, a: any) => sum + BigInt(a), 0n)
  dailyFees.add(USDG, redemptionFeeUsdg, METRIC.MINT_REDEEM_FEES)
  dailyUserFees.add(USDG, redemptionFeeUsdg, METRIC.MINT_REDEEM_FEES)
  dailySupplySideRevenue.add(USDG, redemptionFeeUsdg, LABEL.redeemFeeToFund)

  const accruals = await options.getLogs({ target: LENDING_CORE, eventAbi: ABI.accrueInterest })
  let usdgInterest = 0n
  const interestShares: Record<string, bigint> = {}
  for (const a of accruals) {
    const loan = MARKETS[String(a.id).toLowerCase()]
    if (!loan) continue
    if (loan === USDG) usdgInterest += BigInt(a.interest)
    else interestShares[loan] = (interestShares[loan] ?? 0n) + BigInt(a.interest)
  }
  const interest = usdgInterest + await sharesToUsdg(options, interestShares)
  dailyFees.add(USDG, interest, METRIC.BORROW_INTEREST)
  dailySupplySideRevenue.add(USDG, interest, LABEL.interestToLenders)

  const buybacks = await options.getLogs({ target: BUYBACK_KEEPER, eventAbi: ABI.bought })
  for (const b of buybacks) {
    dailyHoldersRevenue.add(USDG, b.usdgIn, METRIC.TOKEN_BUY_BACK)
    dailyProtocolRevenue.subtractToken(USDG, b.usdgIn, LABEL.hookToTreasury)
  }

  return { dailyFees, dailyUserFees, dailyRevenue, dailySupplySideRevenue, dailyProtocolRevenue, dailyHoldersRevenue }
}

const methodology = {
  Fees: 'The hook fee on every swap in a G-Fund pool, mint fees, seat link commissions, the 1% redemption fee, and the borrow interest the funds\' leveraged engines pay on Goldstein\'s lending markets. The pools\' Uniswap v4 LP fees are not included.',
  UserFees: 'The hook fee, mint fees, seat link commissions and redemption fees paid by traders, minters and redeemers.',
  Revenue: 'The hook fee\'s Treasury share and mint fees paid to the Goldstein Treasury.',
  SupplySideRevenue: 'The hook fee\'s shares paid to seats (weighted by the USD minted through each seat times its rank multiplier), into each fund for its holders and to the fund\'s creator; seat link commissions; the redemption fee kept in the fund; and borrow interest paid to lenders.',
  ProtocolRevenue: 'The hook fee\'s Treasury share and mint fees, less the USDG the Treasury spends buying back GLDSTN through its buyback contract.',
  HoldersRevenue: 'USDG the Treasury spends buying back GLDSTN through its buyback contract.',
}

const breakdownMethodology = {
  Fees: {
    [LABEL.hookFees]: 'Fee in USDG taken by Goldstein\'s pool hook on every swap in a G-Fund pool, on top of the LP fee.',
    [METRIC.MINT_REDEEM_FEES]: 'Mint fees and seat link commissions paid in USDG when minting fund shares, and the 1% redemption fee kept from redeemed shares (valued at NAV).',
    [METRIC.BORROW_INTEREST]: 'Interest paid by the funds\' leveraged engines on Goldstein\'s lending markets.',
  },
  UserFees: {
    [LABEL.hookFees]: 'Fee in USDG taken by Goldstein\'s pool hook on every swap in a G-Fund pool, on top of the LP fee.',
    [METRIC.MINT_REDEEM_FEES]: 'Mint fees, seat link commissions and redemption fees paid by minters and redeemers.',
  },
  Revenue: {
    [LABEL.hookToTreasury]: 'The hook fee\'s share sent to the Goldstein Treasury, plus any seat share a FeeShare forwards to it when a fund has no seat weight.',
    [LABEL.mintFeeToTreasury]: 'Mint fees sent to the Goldstein Treasury.',
  },
  SupplySideRevenue: {
    [LABEL.hookToSeats]: 'The hook fee\'s share paid through each fund\'s FeeShare to seats, weighted by the USD minted through each seat times its rank multiplier; less any part forwarded to the Treasury.',
    [LABEL.hookToFund]: 'The hook fee\'s share paid into the fund\'s book, raising its NAV for all holders.',
    [LABEL.hookToCreator]: 'The hook fee\'s share paid to the owner of the seat that chartered the fund.',
    [LABEL.loadToSeats]: 'Commission (0-5%, set by the seat) paid to the seat whose link the minter used.',
    [LABEL.redeemFeeToFund]: 'The 1% redemption fee, kept in the fund for the holders who stay.',
    [LABEL.interestToLenders]: 'Borrow interest paid to gUSDG, gHOOD and gAIX lenders (the markets\' protocol fee is 0).',
  },
  ProtocolRevenue: {
    [LABEL.hookToTreasury]: 'The hook fee\'s share sent to the Goldstein Treasury, less the USDG it spends buying back GLDSTN.',
    [LABEL.mintFeeToTreasury]: 'Mint fees sent to the Goldstein Treasury.',
  },
  HoldersRevenue: {
    [METRIC.TOKEN_BUY_BACK]: 'USDG the Treasury spends buying back GLDSTN through its buyback contract.',
  },
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ROBINHOOD],
  start: '2026-10-28',
  // buybacks spend USDG the Treasury earned in earlier windows, and FeeShares forward USDG to the Treasury that seats earned earlier
  allowNegativeValue: true,
  methodology,
  breakdownMethodology,
}

export default adapter
