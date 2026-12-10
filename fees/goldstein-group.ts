import ADDRESSES from '../helpers/coreAssets.json'
import { FetchOptions, SimpleAdapter } from '../adapters/types'
import { CHAIN } from '../helpers/chains'
import { METRIC } from '../helpers/metrics'

// Goldstein Group: G-Funds on Robinhood Chain (https://www.goldsteingroup.xyz).
// Every fund trades in one Uniswap v4 pool quoted in USDG, on Goldstein's FundPoolHook. On every swap the hook takes a fee
// in USDG on top of the pool's LP fee (as a hook delta, so it is not part of the v4 Swap event's fee) and splits it in the
// same transaction (TaxSplit):
//   toDistributors -> the fund's FeeShare, which pays seat holders pro rata to the USD they minted through their seat
//                     x the seat's rank multiplier (from the GLDSTN staked in it; only a seat can stake): revenue to GLDSTN holders,
//   toCreator      -> the current owner of the seat that chartered the fund (0 on house pools),
//   toFund         -> the fund's own book, i.e. its holders,
//   toTreasury     -> the remainder, to the hook's immutable feeRecipient (the Goldstein Treasury).
// The pools' LP fees are NOT counted here: they are Uniswap v4 LP fees, already counted by dexs/uniswap-v4.ts on Robinhood.
const FUND_POOL_HOOK = '0x71b971dAbD4c91b3ED84E5e35d6237d5ef8550CC' // FundPoolHook (governor = FundPoolSeeder 0x59F9…53fe)

// The fund vaults (ERC-4626 share tokens), as in DefiLlama-Adapters projects/goldstein/index.js, and each fund's pool id:
// keccak(PoolKey{ sorted(vault, USDG), fee 0x800000 (dynamic), tickSpacing 60, FUND_POOL_HOOK })
const FUNDS = [
  { name: 'gAIX', vault: '0x0a4Be7073bc336e451082502D768E8D644CA780c', poolId: '0xca9668280f36d33e1f2d4718d7d90a3cbcb84dec9a5959af16a98a9616a2fdeb' },
  { name: 'gHOOD', vault: '0x5BE5B092ad0D1f0C81f394F0E00086196115779c', poolId: '0x34ed7ad6ea9677fe43435ece8802d14c252f1eac613f15dceaf16ea732846989' },
  { name: 'gsHOOD', vault: '0x6097C97446606F4D916286F73D381D032cDE7757', poolId: '0x3d560f3ffc8710faf8d17de7604d1ea9ca51fce8a000d284343f69f14e8794a0' },
  { name: 'gHOOD3x', vault: '0x6625D7704133CdF07dB1E01c3B597eBC8348E356', poolId: '0xb8b330e4881f83e81211a947feabedf75418822e5cd5e1c76ca866be38d2c1b1' },
]
const FUND_VAULTS = FUNDS.map(f => f.vault)
const FUND_POOL_IDS = new Set(FUNDS.map(f => f.poolId))
const GHOOD = FUNDS[1].vault

// Goldstein's own lending core (Morpho Blue v1.0.0 bytecode; a separate deployment, not the Morpho Blue instance
// 0x9D53…1010 counted in fees/morpho) and its two markets. Both market fees are 0, so all interest goes to the lenders.
const LENDING_CORE = '0x05B8818B45c6cF2b66C5b4E92fBE2D62a8E53bF4'
const MARKETS: Record<string, { loanToken: 'USDG' | 'GHOOD' }> = {
  // USDG lent by gUSDG (0xAbBF…7534) to the gHOOD3x long engine
  '0xb19f2319f657bf75ab4cc7978680eb8e35d7372b0387d14caa11b7f9b7efa703': { loanToken: 'USDG' },
  // gHOOD lent to the gsHOOD short engine
  '0xcbbc40c5fc11c290fbf4e2026ea895eb65285f2df18c2e679ce8b195931b1227': { loanToken: 'GHOOD' },
}

// GLDSTN buybacks paid with Treasury USDG, counted by the USDG spent (GLDSTN 0xfCE3…266E)
const BUYBACK_KEEPER = '0x93D36ab16D3aBe1410FA8c5b5bd79AD7825ed79e' // GldstnBuyback: buys with what the Treasury sweeps to it
const TREASURY = '0x1F388b0259B89cf2c34606645A1C04A10c0D4741' // its sealed shaper (destinationOf(10)) also buys by hand
const SHAPER_DESTINATION = 10
const GLDSTN = '0xfCE34D21A92069100E3226638140706cF03a266E'
const USDG = ADDRESSES.robinhood.USDG

const ABI = {
  taxSplit: 'event TaxSplit(bytes32 indexed id, uint256 toDistributors, uint256 toCreator, uint256 toFund, uint256 toTreasury)',
  forwardedToTreasury: 'event RewardForwardedToTreasury(address indexed token, uint256 amount, address indexed treasury)',
  creationFeePaid: 'event CreationFeePaid(uint256 indexed round, uint256 indexed seatId, address treasury, uint256 fee)',
  loadPaid: 'event LoadPaid(uint256 indexed round, uint256 indexed seatId, address to, uint256 amount)',
  redemptionFeeRetained: 'event RedemptionFeeRetained(address indexed holder, uint256 feeShares)',
  accrueInterest: 'event AccrueInterest(bytes32 indexed id, uint256 prevBorrowRate, uint256 interest, uint256 feeShares)',
  bought: 'event Bought(uint256 usdgIn, uint256 gldstnOut, int24 averageTick, int24 limitTick, int24 tickBefore, int24 tickAfter)',
  swapped: 'event Swapped(address indexed tokenIn, address indexed tokenOut, uint256 spent, uint256 received)',
}

const LABEL = {
  hookFees: 'Fund Pool Hook Fees',
  hookToSeats: 'Hook Fees To Seat Holders',
  hookToTreasury: 'Hook Fees To Treasury',
  hookToFund: 'Hook Fees To Fund Holders',
  hookToCreator: 'Hook Fees To Fund Creators',
  mintFeeToTreasury: 'Mint Fees To Treasury',
  loadToSeats: 'Mint Loads To Referring Seats',
  redeemFeeToFund: 'Redemption Fees To Fund Holders',
  interestToLenders: 'Borrow Interest To Lenders',
}

// a fee kept in fund shares is valued in USDG at the window's last block (ERC-4626 convertToAssets = the fund's mark)
async function sharesToUsdg(options: FetchOptions, items: { vault: string, shares: bigint }[]): Promise<bigint[]> {
  if (!items.length) return []
  const assets = await options.toApi.multiCall({
    abi: 'function convertToAssets(uint256 shares) view returns (uint256)',
    calls: items.map(i => ({ target: i.vault, params: [i.shares.toString()] })),
  })
  return assets.map((a: any) => BigInt(a))
}

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances()
  const dailyUserFees = options.createBalances()
  const dailyRevenue = options.createBalances()
  const dailySupplySideRevenue = options.createBalances()
  const dailyProtocolRevenue = options.createBalances()
  const dailyHoldersRevenue = options.createBalances()

  // 1. the pool hook fee, every leg in USDG, on the four fund pools
  const splits = await options.getLogs({ target: FUND_POOL_HOOK, eventAbi: ABI.taxSplit })
  for (const s of splits) {
    if (!FUND_POOL_IDS.has(String(s.id).toLowerCase())) continue
    const [toSeats, toCreator, toFund, toTreasury] = [s.toDistributors, s.toCreator, s.toFund, s.toTreasury].map(BigInt)
    const fee = toSeats + toCreator + toFund + toTreasury
    dailyFees.add(USDG, fee, LABEL.hookFees)
    dailyUserFees.add(USDG, fee, LABEL.hookFees)
    // the seats' share goes to seat holders: only a seat can stake GLDSTN, and a seat's share rises with its rank
    dailyRevenue.add(USDG, toSeats, LABEL.hookToSeats)
    dailyHoldersRevenue.add(USDG, toSeats, LABEL.hookToSeats)
    dailySupplySideRevenue.add(USDG, toCreator, LABEL.hookToCreator)
    dailySupplySideRevenue.add(USDG, toFund, LABEL.hookToFund)
    dailyRevenue.add(USDG, toTreasury, LABEL.hookToTreasury)
    dailyProtocolRevenue.add(USDG, toTreasury, LABEL.hookToTreasury)
  }
  // a FeeShare with no seat weight forwards what it receives to the Treasury: that part did not go to seats
  // a fund launched after the window has no contract yet: its feeShare read fails and it is skipped (before the first
  // fund exists there is no FeeShare at all, and nothing to query)
  const feeShares = (await options.toApi.multiCall({ abi: 'address:feeShare', calls: FUND_VAULTS, permitFailure: true })).filter(Boolean)
  const forwarded = feeShares.length ? await options.getLogs({ targets: feeShares, eventAbi: ABI.forwardedToTreasury }) : []
  for (const f of forwarded) {
    if (f.token.toLowerCase() !== USDG.toLowerCase()) continue
    dailyRevenue.subtractToken(USDG, f.amount, LABEL.hookToSeats)
    dailyHoldersRevenue.subtractToken(USDG, f.amount, LABEL.hookToSeats)
    dailyRevenue.add(USDG, f.amount, LABEL.hookToTreasury)
    dailyProtocolRevenue.add(USDG, f.amount, LABEL.hookToTreasury)
  }

  // 2. mint and redeem fees on the fund vaults
  const creationFees = await options.getLogs({ targets: FUND_VAULTS, eventAbi: ABI.creationFeePaid })
  const loads = await options.getLogs({ targets: FUND_VAULTS, eventAbi: ABI.loadPaid })
  const redemptionFees = await options.getLogs({ targets: FUND_VAULTS, eventAbi: ABI.redemptionFeeRetained, flatten: false })
  for (const l of creationFees) {
    dailyFees.add(USDG, l.fee, METRIC.MINT_REDEEM_FEES)
    dailyUserFees.add(USDG, l.fee, METRIC.MINT_REDEEM_FEES)
    dailyRevenue.add(USDG, l.fee, LABEL.mintFeeToTreasury)
    dailyProtocolRevenue.add(USDG, l.fee, LABEL.mintFeeToTreasury)
  }
  for (const l of loads) {
    dailyFees.add(USDG, l.amount, METRIC.MINT_REDEEM_FEES)
    dailyUserFees.add(USDG, l.amount, METRIC.MINT_REDEEM_FEES)
    dailySupplySideRevenue.add(USDG, l.amount, LABEL.loadToSeats)
  }
  // the redemption fee is kept as fund shares for the holders who stay (no transfer); the arb router is exempt
  const retained = (redemptionFees as any[][]).flatMap((logs, i) => logs.map((l: any) => ({ vault: FUND_VAULTS[i], shares: BigInt(l.feeShares) })))
  for (const usdg of await sharesToUsdg(options, retained)) {
    dailyFees.add(USDG, usdg, METRIC.MINT_REDEEM_FEES)
    dailyUserFees.add(USDG, usdg, METRIC.MINT_REDEEM_FEES)
    dailySupplySideRevenue.add(USDG, usdg, LABEL.redeemFeeToFund)
  }

  // 3. borrow interest on Goldstein's lending core (the borrowers are the funds' own engines)
  const accruals = await options.getLogs({ target: LENDING_CORE, eventAbi: ABI.accrueInterest })
  const ghoodInterest: { vault: string, shares: bigint }[] = []
  for (const a of accruals) {
    const market = MARKETS[String(a.id).toLowerCase()]
    if (!market) continue
    if (market.loanToken === 'USDG') {
      dailyFees.add(USDG, a.interest, METRIC.BORROW_INTEREST)
      dailySupplySideRevenue.add(USDG, a.interest, LABEL.interestToLenders)
    } else ghoodInterest.push({ vault: GHOOD, shares: BigInt(a.interest) })
  }
  for (const usdg of await sharesToUsdg(options, ghoodInterest)) {
    dailyFees.add(USDG, usdg, METRIC.BORROW_INTEREST)
    dailySupplySideRevenue.add(USDG, usdg, LABEL.interestToLenders)
  }

  // 4. GLDSTN buybacks paid with Treasury USDG: a reclassification from protocol revenue to holders revenue
  let bought = 0n
  for (const b of await options.getLogs({ target: BUYBACK_KEEPER, eventAbi: ABI.bought })) bought += BigInt(b.usdgIn)
  // the shaper also swaps to place the GLDSTN floor, in both directions: its net USDG -> GLDSTN spend counts as a buyback,
  // kept signed so a buy in one window and a sell in the next net out in the daily sum, wherever the hour boundary falls.
  // Before the Treasury had a shaper, destinationOf(10) reverts: no shaper, no shaper buybacks (a node error still throws)
  const shaper = await options.toApi.call({ target: TREASURY, abi: 'function destinationOf(uint8 kind) view returns (address)', params: [SHAPER_DESTINATION], permitFailure: true })
  if (shaper && shaper !== ADDRESSES.null) {
    for (const s of await options.getLogs({ target: shaper, eventAbi: ABI.swapped })) {
      const tokenIn = s.tokenIn.toLowerCase(), tokenOut = s.tokenOut.toLowerCase()
      if (tokenIn === USDG.toLowerCase() && tokenOut === GLDSTN.toLowerCase()) bought += BigInt(s.spent)
      else if (tokenIn === GLDSTN.toLowerCase() && tokenOut === USDG.toLowerCase()) bought -= BigInt(s.received)
    }
  }
  dailyHoldersRevenue.add(USDG, bought, METRIC.TOKEN_BUY_BACK)
  dailyProtocolRevenue.subtractToken(USDG, bought, LABEL.hookToTreasury)

  return { dailyFees, dailyUserFees, dailyRevenue, dailySupplySideRevenue, dailyProtocolRevenue, dailyHoldersRevenue }
}

const methodology = {
  Fees: 'Fees paid on Goldstein G-Funds: the hook fee on every swap in a G-Fund pool, mint fees, seat loads and the redemption fee on every redemption from a fund vault, and the borrow interest the funds\' leveraged engines pay on Goldstein\'s lending markets. The pools\' LP fees are not included (they are counted under Uniswap v4 and Fables).',
  UserFees: 'The hook fee, mint fees, seat loads and redemption fees paid by traders, minters and redeemers.',
  Revenue: 'The hook fee\'s share paid to seat holders, the hook fee\'s Treasury share, and mint fees paid to the Goldstein Treasury.',
  SupplySideRevenue: 'The hook fee\'s shares paid into each fund for its holders and to the fund\'s creator; seat loads paid to the seat that referred the mint; the redemption fee kept in the fund for its holders; and borrow interest paid to lenders.',
  ProtocolRevenue: 'The hook fee\'s Treasury share and mint fees, less the USDG the Treasury spends buying back GLDSTN.',
  HoldersRevenue: 'The hook fee\'s share paid to seat holders (seats are Goldstein\'s GLDSTN staking positions: only a seat can stake, and a seat\'s share rises with its rank), and USDG the Treasury spends buying back GLDSTN.',
}

const breakdownMethodology = {
  Fees: {
    [LABEL.hookFees]: 'Fee in USDG taken by Goldstein\'s pool hook on every swap in a G-Fund pool, on top of the LP fee.',
    [METRIC.MINT_REDEEM_FEES]: 'Mint fees and seat loads paid in USDG when minting fund shares, and the redemption fee kept from redeemed shares (valued at the fund\'s NAV).',
    [METRIC.BORROW_INTEREST]: 'Interest paid by the funds\' leveraged engines on Goldstein\'s lending markets.',
  },
  UserFees: {
    [LABEL.hookFees]: 'Fee in USDG taken by Goldstein\'s pool hook on every swap in a G-Fund pool, on top of the LP fee.',
    [METRIC.MINT_REDEEM_FEES]: 'Mint fees, seat loads and redemption fees paid by minters and redeemers.',
  },
  Revenue: {
    [LABEL.hookToSeats]: 'The hook fee\'s share paid through each fund\'s FeeShare to seat holders, weighted by the USD minted through each seat and the seat\'s rank.',
    [LABEL.hookToTreasury]: 'The hook fee\'s share sent to the Goldstein Treasury, including any seat share forwarded to it when a fund has no seat weight.',
    [LABEL.mintFeeToTreasury]: 'Mint fees sent to the Goldstein Treasury.',
  },
  SupplySideRevenue: {
    [LABEL.hookToFund]: 'The hook fee\'s share paid into the fund\'s book, raising its NAV for all holders.',
    [LABEL.hookToCreator]: 'The hook fee\'s share paid to the owner of the seat that chartered the fund.',
    [LABEL.loadToSeats]: 'Seat loads paid to the seat whose link the minter used.',
    [LABEL.redeemFeeToFund]: 'The redemption fee, kept in the fund for the holders who stay.',
    [LABEL.interestToLenders]: 'Borrow interest paid to the lenders (the markets\' protocol fee is 0).',
  },
  ProtocolRevenue: {
    [LABEL.hookToTreasury]: 'The hook fee\'s share sent to the Goldstein Treasury, less the Treasury USDG spent buying back GLDSTN.',
    [LABEL.mintFeeToTreasury]: 'Mint fees sent to the Goldstein Treasury.',
  },
  HoldersRevenue: {
    [LABEL.hookToSeats]: 'The hook fee\'s share paid to seat holders, the only GLDSTN stakers.',
    [METRIC.TOKEN_BUY_BACK]: 'USDG the Treasury spends buying GLDSTN: its buyback keeper, and its shaper\'s net USDG to GLDSTN swaps.',
  },
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ROBINHOOD],
  start: '2026-10-28', // the funds' vaults and pools were deployed on 2026-10-28 (block 100,084,262)
  // negative values are expected: protocol revenue goes negative in a window where the Treasury buys back GLDSTN with
  // USDG earned earlier (fees/AGENTS.md: holders revenue funded from the protocol's side is a reclassification), and
  // the seats' share goes negative in a window where a FeeShare forwards to the Treasury USDG it received earlier, and
  // the buyback goes negative in a window where the shaper sells back GLDSTN it bought earlier
  allowNegativeValue: true,
  methodology,
  breakdownMethodology,
}

export default adapter
