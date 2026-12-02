import ADDRESSES from '../helpers/coreAssets.json'
import { FetchOptions, SimpleAdapter } from '../adapters/types'
import { CHAIN } from '../helpers/chains'

const FEE_RECEIVER = '0x4aa7237527A120c5aFD8Eb89718b57DaB3EDb6cc'
// FEE_RECEIVER.activeDistributor()
const LAUNCH_DISTRIBUTOR = '0xB6583f04e8C606e9F07E39e754Aba77B250Dc3FD'
const GENESIS_VAULT = '0x8AAAF9a22f439589987B8f1e69d79ca4f648C297'
const SWAP_FEE_HOOK = '0x2a8dfC6608Dd8cC8DcB385F8876947F181c1D0ec'
// creator of the protocol's own public pools
const GOVERNANCE_SAFE = '0x603A8A2f22ac1d61E9c932A4F6Fa23170CEcb9Ff'
const STATICS = '0x2d8d6F4A93AcD7a916A5a654ec8b690bA3B3EAdd'
const WETH = ADDRESSES.robinhood.WETH

const EVENTS = {
  reserveFunded: 'event ReserveFunded(uint256 grossWeth, uint256 reserveWeth, uint256 distributorWeth)',
  feesHarvested: 'event FeesHarvested(address indexed distributor, address indexed asset, uint256 amount, uint256 cumulativeAmount)',
  revenueAccrued: 'event RevenueAccrued(address indexed asset, uint256 amount, uint256 genesisAmount, uint256 treasuryAmount, uint256 indexRay)',
  genesisPurchased: 'event GenesisPurchased(address indexed payer, address indexed receiver, uint256 indexed tokenId, uint256 staticsPrice, uint256 reserveBuyIn, uint256 nativeFee)',
  creditOpened: 'event GenesisCreditOpened(uint256 indexed genesisId, address indexed owner, uint256 principal, uint40 maturity, uint256 nativeFee)',
  creditExtended: 'event GenesisCreditExtended(uint256 indexed genesisId, address indexed owner, uint40 previousMaturity, uint40 newMaturity, uint256 nativeFee)',
  creditDrawn: 'event GenesisCreditDrawn(uint256 indexed genesisId, address indexed owner, uint256 amount, uint256 newPrincipal, uint256 nativeFee)',
  swapLegFeeAccrued: 'event SwapLegFeeAccrued(bytes32 indexed poolId, address indexed currency, bool indexed specifiedLeg, uint256 realizedAmount, uint256 chargedAmount, uint256 polAmount, uint256 basketStakerAmount, uint256 staticsStakerAmount, uint256 creatorAmount, uint256 treasuryAmount)',
}

const LABELS = {
  LAUNCH_FEES: 'Launch Pool LP Fees',
  HOOK_FEES: 'Swap Hook Fees',
  ACQUISITION_FEES: 'Genesis Acquisition Fees',
  CREDIT_FEES: 'Genesis Credit Fees',
  LAUNCH_TO_RESERVE: 'Launch Pool LP Fees To Genesis Reserve',
  LAUNCH_TO_GENESIS: 'Launch Pool LP Fees To Genesis Holders',
  LAUNCH_TO_TREASURY: 'Launch Pool LP Fees To Treasury',
  HOOK_TO_TREASURY: 'Swap Hook Fees To Treasury',
  HOOK_TO_POL: 'Swap Hook Fees To Protocol-Owned Liquidity',
  HOOK_CREATOR_TO_PROTOCOL: 'Swap Hook Creator Fees To Protocol',
  HOOK_TO_STAKERS: 'Swap Hook Fees To STATICS Stakers',
  HOOK_TO_CREATORS: 'Swap Hook Fees To Pool Creators',
  HOOK_TO_BASKET_STAKERS: 'Swap Hook Fees To Basket Stakers',
  ACQUISITION_TO_RESERVE: 'Genesis Acquisition Fees To Genesis Reserve',
  CREDIT_TO_RESERVE: 'Genesis Credit Fees To Genesis Reserve',
  CREDIT_TO_TREASURY: 'Genesis Credit Fees To Treasury',
}

// the hook reports native ETH as the zero currency
const toToken = (currency: string) => currency.toLowerCase() === ADDRESSES.null ? ADDRESSES.null : currency

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances()
  const dailyRevenue = options.createBalances()
  const dailyProtocolRevenue = options.createBalances()
  const dailyHoldersRevenue = options.createBalances()
  const dailySupplySideRevenue = options.createBalances()
  const toProtocol = (token: string, amount: any, label: string) => {
    dailyRevenue.add(token, amount, label)
    dailyProtocolRevenue.add(token, amount, label)
  }
  const toHolders = (token: string, amount: any, label: string) => {
    dailyRevenue.add(token, amount, label)
    dailyHoldersRevenue.add(token, amount, label)
  }

  const [reserveFunded, feesHarvested, revenueAccrued, purchases, creditLogs, swapLegs] = await Promise.all([
    options.getLogs({ target: FEE_RECEIVER, eventAbi: EVENTS.reserveFunded }),
    options.getLogs({ target: FEE_RECEIVER, eventAbi: EVENTS.feesHarvested }),
    options.getLogs({ target: LAUNCH_DISTRIBUTOR, eventAbi: EVENTS.revenueAccrued }),
    options.getLogs({ target: GENESIS_VAULT, eventAbi: EVENTS.genesisPurchased }),
    Promise.all([EVENTS.creditOpened, EVENTS.creditExtended, EVENTS.creditDrawn].map(eventAbi => options.getLogs({ target: GENESIS_VAULT, eventAbi }))),
    options.getLogs({ target: SWAP_FEE_HOOK, eventAbi: EVENTS.swapLegFeeAccrued }),
  ])

  // launch pool: WETH splits between the Genesis reserve and the distributor, STATICS goes to the distributor
  for (const log of reserveFunded) {
    dailyFees.add(WETH, log.grossWeth, LABELS.LAUNCH_FEES)
    toHolders(WETH, log.reserveWeth, LABELS.LAUNCH_TO_RESERVE)
  }
  for (const log of feesHarvested) {
    const asset = log.asset.toLowerCase()
    if (asset === WETH.toLowerCase()) continue // the distributor part of grossWeth above
    if (asset !== STATICS.toLowerCase()) throw new Error(`statics: unknown harvested asset ${log.asset}`)
    dailyFees.add(STATICS, log.amount, LABELS.LAUNCH_FEES)
  }
  for (const log of revenueAccrued) {
    const asset = log.asset.toLowerCase()
    if (asset !== WETH.toLowerCase() && asset !== STATICS.toLowerCase()) throw new Error(`statics: unknown distributor asset ${log.asset}`)
    toHolders(log.asset, log.genesisAmount, LABELS.LAUNCH_TO_GENESIS)
    toProtocol(log.asset, log.treasuryAmount, LABELS.LAUNCH_TO_TREASURY)
  }

  // Genesis vault: the acquisition fee joins the reserve, credit fees are split by creditServiceReserveShareBps
  for (const log of purchases) {
    dailyFees.add(ADDRESSES.null, log.nativeFee, LABELS.ACQUISITION_FEES)
    toHolders(ADDRESSES.null, log.nativeFee, LABELS.ACQUISITION_TO_RESERVE)
  }
  const creditFees = creditLogs.flat()
  if (creditFees.length) {
    const reserveShareBps = BigInt(await options.toApi.call({ target: GENESIS_VAULT, abi: 'uint16:creditServiceReserveShareBps' }))
    for (const log of creditFees) {
      const fee = BigInt(log.nativeFee)
      const reservePortion = fee * reserveShareBps / 10_000n
      dailyFees.add(ADDRESSES.null, fee, LABELS.CREDIT_FEES)
      toHolders(ADDRESSES.null, reservePortion, LABELS.CREDIT_TO_RESERVE)
      toProtocol(ADDRESSES.null, fee - reservePortion, LABELS.CREDIT_TO_TREASURY)
    }
  }

  // swap hook: the event carries the whole split of each charged leg
  const poolIds = [...new Set(swapLegs.map((log: any) => log.poolId))]
  const registrations = await options.toApi.multiCall({ target: SWAP_FEE_HOOK, abi: 'function poolRegistration(bytes32) view returns ((address currency0, address currency1, uint8 kind, address creator, bool registered))', calls: poolIds.map(poolId => ({ params: [poolId] })) })
  const creatorByPool = Object.fromEntries(poolIds.map((poolId, i) => [poolId, registrations[i].creator.toLowerCase()]))
  for (const log of swapLegs) {
    const token = toToken(log.currency)
    dailyFees.add(token, log.chargedAmount, LABELS.HOOK_FEES)
    toProtocol(token, log.treasuryAmount, LABELS.HOOK_TO_TREASURY)
    toProtocol(token, log.polAmount, LABELS.HOOK_TO_POL)
    toHolders(token, log.staticsStakerAmount, LABELS.HOOK_TO_STAKERS)
    dailySupplySideRevenue.add(token, log.basketStakerAmount, LABELS.HOOK_TO_BASKET_STAKERS)
    if (creatorByPool[log.poolId] === GOVERNANCE_SAFE.toLowerCase()) toProtocol(token, log.creatorAmount, LABELS.HOOK_CREATOR_TO_PROTOCOL)
    else dailySupplySideRevenue.add(token, log.creatorAmount, LABELS.HOOK_TO_CREATORS)
  }

  return { dailyFees, dailyUserFees: dailyFees, dailyRevenue, dailyProtocolRevenue, dailyHoldersRevenue, dailySupplySideRevenue }
}

const methodology = {
  Fees: "Statics' share of the trading fees on the STATICS/WETH Doppler launch pool, the swap fee its hook charges on Statics pools, and the native ETH fees for buying a Genesis from the vault and for Genesis credit. Fees paid in STATICS count only while STATICS has a DefiLlama price.",
  UserFees: 'Launch pool trading fees, hook swap fees and Genesis fees, all paid by users.',
  Revenue: 'All fees except the hook fee shares paid to third-party pool creators and basket stakers.',
  ProtocolRevenue: "Fees sent to the Statics treasury: its share of launch pool fees, the treasury and protocol-owned-liquidity shares of hook fees, the creator share on the protocol's own pools, and 90% of Genesis credit fees.",
  HoldersRevenue: 'Fees to STATICS holders: launch pool fees to the Genesis ETH reserve and to registered Genesis NFTs (each backed by 180,000 STATICS), the STATICS staker share of hook fees, Genesis acquisition fees and 10% of Genesis credit fees to the reserve.',
  SupplySideRevenue: 'Hook fee shares paid to third-party pool creators and basket stakers.',
}

const breakdownMethodology = {
  Fees: {
    [LABELS.LAUNCH_FEES]: "Statics' 95% share of the trading fees on the STATICS/WETH Doppler Multicurve launch pool, harvested in WETH and STATICS.",
    [LABELS.HOOK_FEES]: 'Swap fee the Statics hook charges on both legs of each swap in Statics public pools.',
    [LABELS.ACQUISITION_FEES]: 'Native ETH fee paid for each Genesis bought from the vault.',
    [LABELS.CREDIT_FEES]: 'Native ETH fees to open, draw on or extend credit against a Genesis.',
  },
  UserFees: {
    [LABELS.LAUNCH_FEES]: "Statics' 95% share of the trading fees on the STATICS/WETH Doppler Multicurve launch pool, harvested in WETH and STATICS.",
    [LABELS.HOOK_FEES]: 'Swap fee the Statics hook charges on both legs of each swap in Statics public pools.',
    [LABELS.ACQUISITION_FEES]: 'Native ETH fee paid for each Genesis bought from the vault.',
    [LABELS.CREDIT_FEES]: 'Native ETH fees to open, draw on or extend credit against a Genesis.',
  },
  Revenue: {
    [LABELS.LAUNCH_TO_RESERVE]: 'WETH share of launch pool fees unwrapped into the permanent Genesis ETH reserve.',
    [LABELS.LAUNCH_TO_GENESIS]: 'Share of launch pool fees streamed to registered Genesis NFTs.',
    [LABELS.LAUNCH_TO_TREASURY]: 'Share of launch pool fees claimable by the Statics treasury.',
    [LABELS.HOOK_TO_TREASURY]: 'Treasury share of hook swap fees.',
    [LABELS.HOOK_TO_POL]: 'Hook swap fees kept to fund protocol-owned liquidity.',
    [LABELS.HOOK_CREATOR_TO_PROTOCOL]: 'Pool creator share of hook swap fees on pools created by the Statics governance Safe.',
    [LABELS.HOOK_TO_STAKERS]: 'Hook swap fees paid to STATICS stakers.',
    [LABELS.ACQUISITION_TO_RESERVE]: 'Genesis acquisition fees added to the Genesis ETH reserve.',
    [LABELS.CREDIT_TO_RESERVE]: 'Reserve share of Genesis credit fees.',
    [LABELS.CREDIT_TO_TREASURY]: 'Treasury share of Genesis credit fees.',
  },
  ProtocolRevenue: {
    [LABELS.LAUNCH_TO_TREASURY]: 'Share of launch pool fees claimable by the Statics treasury.',
    [LABELS.HOOK_TO_TREASURY]: 'Treasury share of hook swap fees.',
    [LABELS.HOOK_TO_POL]: 'Hook swap fees kept to fund protocol-owned liquidity.',
    [LABELS.HOOK_CREATOR_TO_PROTOCOL]: 'Pool creator share of hook swap fees on pools created by the Statics governance Safe.',
    [LABELS.CREDIT_TO_TREASURY]: 'Treasury share of Genesis credit fees.',
  },
  HoldersRevenue: {
    [LABELS.LAUNCH_TO_RESERVE]: 'WETH share of launch pool fees unwrapped into the permanent Genesis ETH reserve.',
    [LABELS.LAUNCH_TO_GENESIS]: 'Share of launch pool fees streamed to registered Genesis NFTs.',
    [LABELS.HOOK_TO_STAKERS]: 'Hook swap fees paid to STATICS stakers.',
    [LABELS.ACQUISITION_TO_RESERVE]: 'Genesis acquisition fees added to the Genesis ETH reserve.',
    [LABELS.CREDIT_TO_RESERVE]: 'Reserve share of Genesis credit fees.',
  },
  SupplySideRevenue: {
    [LABELS.HOOK_TO_CREATORS]: 'Pool creator share of hook swap fees on pools created by third parties.',
    [LABELS.HOOK_TO_BASKET_STAKERS]: 'Hook swap fees paid to basket stakers on basket pools.',
  },
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ROBINHOOD],
  start: '2026-08-27',
  // launch pool fees are also Uniswap v4 LP fees in dexs/uniswap-v4
  doublecounted: true,
  methodology,
  breakdownMethodology,
}

export default adapter
