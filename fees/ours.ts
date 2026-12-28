import type { FetchOptions, SimpleAdapter } from '../adapters/types'
import { CHAIN } from '../helpers/chains'
import ADDRESSES from '../helpers/coreAssets.json'
import { amount, emitter, standardEvents } from '../helpers/ours'
import { addTokensReceived } from '../helpers/token'
import { ZeroAddress } from 'ethers'

// BSC deployments from https://ours.meme. ProjectRegistry locks policy version 1.
// https://github.com/oursmemeg-dev/ours-contracts/tree/main/contracts/memeperp
const registry = '0xb72Ff2B666C066C71BB899AD8b34F399841b35c9'
const markets = '0x304F87f7b870342F73167DcC7eDe22FA1b527F4a'
const referrals = '0x2A436D3ebAFD68C123b02FAb1f24eF57F64a023c'
const marketFactory = '0xc3770115ADDC80403650A088a558c4cF8Ef37CeA'
const sequencerVault = '0xBdf8fCb131827A8C3C81aa9b7ac54F0F436C3deC'
const treasury = '0x583dE3F000F10a794e8CF91807758cBdd7eb97dc'
const { USDC, WBNB } = ADDRESSES.bsc
const position = 'Position fees'
const liquidation = 'Liquidation fees'
const profit = 'Profit contributions'
const curve = 'Curve fees'
const creation = 'Market creation fees'
const order = 'Gasless order fees'
const platform = 'Platform allocation'
const creationToTreasury = 'Market creation fees to treasury'
const orderToTreasury = 'Gasless order fees to treasury'
const project = 'Project allocation'
const referral = 'Referral rebates'
const keeper = 'Liquidators'
const lp = 'Liquidity providers'
const reserve = 'Risk reserve'

type Charge = { source: string, asset: string, gross: bigint, label: string, tx: string, index: number }
const lower = (address: string) => address.toLowerCase()
const index = (log: any) => Number(log.logIndex ?? log.index)
const unique = (values: string[]) => [...new Set(values)]

async function fetch(options: FetchOptions) {
  const dailyFees = options.createBalances()
  const dailyRevenue = options.createBalances()
  const dailySupplySideRevenue = options.createBalances()
  const logs = (targets: string[], eventAbi: string) => targets.length
    ? options.getLogs({ targets, eventAbi, onlyArgs: false })
    : Promise.resolve([])
  const charges: Charge[] = []
  const addCharge = (log: any, source: string, asset: string, gross: bigint, label: string) => {
    if (gross) charges.push({ source: lower(source), asset: lower(asset), gross, label, tx: log.transactionHash, index: index(log) })
  }

  // The USDC markets emit MpPositionFees when compactEvents is enabled.
  const compact = await logs([emitter], 'event MpPositionFees(bytes32 indexed orderKey,address indexed market,(bytes32,bool,uint256,uint256,uint256 positionFeeAmount) data)')
  for (const log of compact) addCharge(log, log.args.market, USDC, BigInt(log.args.data.positionFeeAmount), position)
  for (const log of await standardEvents(options, 'PositionFeesCollected')) {
    const data = log.args.eventData
    const addresses = Object.fromEntries(data.addressItems.items.map((i: any) => [i.key, i.value]))
    addCharge(log, addresses.market, addresses.collateralToken, amount(data, 'positionFeeAmount'), position)
  }

  // Separate execution events carry amounts actually collected after margin caps.
  // Reserve inflows belong to the insurance fund, not the treasury.
  for (const log of await standardEvents(options, 'MpLiquidationFee')) {
    const data = log.args.eventData
    const gross = amount(data, 'liquidationFeeAmount')
    const liquidator = amount(data, 'keeperAmount')
    const pool = amount(data, 'poolAmount')
    const risk = amount(data, 'liquidationFeeAmountForFeeReceiver')
    if (gross !== liquidator + pool + risk) throw new Error('Unbalanced Ours liquidation')
    dailyFees.add(USDC, gross, liquidation)
    dailySupplySideRevenue.add(USDC, liquidator, keeper)
    dailySupplySideRevenue.add(USDC, pool, lp)
    dailySupplySideRevenue.add(USDC, risk, reserve)
  }
  for (const log of await standardEvents(options, 'ProfitHaircut')) {
    const risk = amount(log.args.eventData, 'riskReserveAmount')
    dailyFees.add(USDC, risk, profit)
    dailySupplySideRevenue.add(USDC, risk, reserve)
  }

  const creationFees = await addTokensReceived({ options, target: treasury, token: USDC, fromAddressFilter: marketFactory })
  dailyFees.add(creationFees, creation)
  dailyRevenue.add(creationFees, creationToTreasury)

  // TransferredOut is router-only, so user withdrawals from the vault are not counted.
  const vaultPayments = await options.getLogs({
    target: sequencerVault,
    eventAbi: 'event TransferredOut(address indexed account, address indexed token, uint256 amount, address receiver)',
  })
  for (const payment of vaultPayments) {
    if (lower(payment.token) !== lower(USDC) || lower(payment.receiver) !== lower(treasury)) continue
    dailyFees.add(USDC, payment.amount, order)
    dailyRevenue.add(USDC, payment.amount, orderToTreasury)
  }

  const active = unique(charges.map(c => c.source))
  const routers = new Map<string, string>()
  const isolated = new Map<string, bigint>()
  const projects = new Map<string, string>()
  if (active.length) {
    const modules = await options.api.multiCall({
      target: markets,
      abi: 'function modules(address) view returns (tuple(address,address,address,address,address,address distributor,address,bool))',
      calls: active,
    })
    const targets = modules.map(m => lower(m.distributor ?? m[5]))
    const read = (abi: string) => options.api.multiCall({ abi, calls: targets.map(target => ({ target })) })
    const tokens = await read('address:project')
    const independent = await read('bool:isIsolated')
    const rates = await read('uint256:PLATFORM_BPS')
    active.forEach((market, i) => {
      routers.set(targets[i], market)
      if (independent[i]) isolated.set(market, BigInt(rates[i]))
      else projects.set(market, lower(tokens[i]))
    })
  }

  // Start just before the first curve registration (XFID, block 141815925). Imported tokens are excluded.
  const launches = await options.getLogs({
    target: registry, fromBlock: 141815924, cacheInCloud: true,
    eventAbi: 'event ProjectRegistered(address indexed project,address indexed curve,address indexed controller)',
  })
  const curves = launches.map(l => lower(l.curve))
  const tokens = launches.map(l => lower(l.project))
  if (curves.length) {
    const quotes = await options.api.multiCall({ abi: 'address:pairToken', calls: curves.map(target => ({ target })) })
    const quote = new Map<string, string>()
    curves.forEach((pool, i) => {
      projects.set(pool, tokens[i])
      quote.set(pool, quotes[i] === ZeroAddress ? WBNB : quotes[i])
    })
    for (const name of ['CurveBuy', 'CurveSell']) {
      const trades = await logs(curves, `event ${name}(address indexed trader,address indexed recipient,uint256,uint256,uint256 fee)`)
      for (const l of trades) addCharge(l, l.address, quote.get(lower(l.address))!, BigInt(l.args.fee), curve)
    }
  }

  // The callback records rebates on execution. Gross events already include them.
  const rebates = new Map<string, { index: number, value: bigint }[]>()
  const key = (tx: string, source: string, gross: bigint) => tx + ':' + source + ':' + gross
  const record = (log: any, source: string, gross: bigint) => {
    const k = key(log.transactionHash, source, gross)
    if (!rebates.has(k)) rebates.set(k, [])
    rebates.get(k)!.push({ index: index(log), value: BigInt(log.args.rebate) })
  }
  const perpRebates = await logs([...routers.keys()], 'event ProfitFeeRecorded(address indexed trader,address indexed referrer,uint256 feeUsdc,uint256 rebate)')
  for (const l of perpRebates) record(l, routers.get(lower(l.address))!, BigInt(l.args.feeUsdc))
  if (curves.length) {
    const memeRebates = await logs([referrals], 'event MemeReferralRebate(address indexed source,address indexed trader,address indexed referrer,address asset,uint256 fee,uint256 rebate)')
    for (const l of memeRebates) record(l, lower(l.args.source), BigInt(l.args.fee))
  }

  const ids = unique(charges.map(c => projects.get(c.source)).filter((p): p is string => !!p))
  const rates = new Map<string, bigint>()
  if (ids.length) {
    const policies = await options.api.multiCall({
      target: registry,
      abi: 'function policyAt(address,uint64) view returns (tuple(tuple(uint16,tuple(bytes32,uint16,uint16,bytes)[]),uint64,address,uint16 platformBps))',
      calls: ids.map(token => ({ params: [token, 1] })),
    })
    ids.forEach((token, i) => rates.set(token, BigInt(policies[i].platformBps ?? policies[i][3])))
  }
  for (const c of charges.sort((a, b) => a.index - b.index)) {
    const queue = rebates.get(key(c.tx, c.source, c.gross))
    const match = queue?.findIndex(r => c.label === position || r.index < c.index) ?? -1
    const rebate = queue && match >= 0 ? queue.splice(match, 1)[0].value : 0n
    const bps = isolated.get(c.source) ?? rates.get(projects.get(c.source)!)
    if (bps === undefined || bps > 10000n || rebate > c.gross) throw new Error('Invalid Ours fee split')
    const net = c.gross - rebate
    const share = net * bps / 10000n
    dailyFees.add(c.asset, c.gross, c.label)
    dailyRevenue.add(c.asset, share, platform)
    dailySupplySideRevenue.add(c.asset, rebate, referral)
    dailySupplySideRevenue.add(c.asset, net - share, project)
  }
  return { dailyFees, dailyUserFees: dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue, dailySupplySideRevenue }
}

const feeDetails = {
  [position]: 'Gross open and close fees, including rebates, at execution.',
  [liquidation]: 'Collateral actually collected at liquidation.',
  [profit]: 'Actual profitable-close contribution to the risk reserve.',
  [curve]: 'CurveBuy and CurveSell fees in the quote asset.',
  [creation]: 'Flat USDC fee paid by creators for each new perpetual market.',
  [order]: 'Flat USDC fee per order when the platform pays the gas for the trader.',
}
const revenueDetails = {
  [platform]: 'Platform rate on the post-rebate fee at execution, rounded down per charge. Later distribution rounding and conversion may differ.',
  [creationToTreasury]: 'Market creation fees, sent in full to the treasury.',
  [orderToTreasury]: 'Gasless order fees, sent in full to the treasury.',
}
const adapter: SimpleAdapter = {
  version: 2,
  chains: [CHAIN.BSC],
  start: '2026-12-27',
  pullHourly: true,
  fetch,
  methodology: {
    Fees: 'Position, liquidation and bonding curve fees, the risk reserve contribution on profitable closes, market creation fees and gasless order fees. Excludes buy and sell taxes on launched tokens.',
    UserFees: 'Position, liquidation and bonding curve fees, risk reserve contributions, market creation fees and gasless order fees paid by users.',
    Revenue: 'Platform share of position and bonding curve fees after referral rebates, plus all market creation and gasless order fees.',
    ProtocolRevenue: 'Platform share of position and bonding curve fees after referral rebates, plus all market creation and gasless order fees, kept by the protocol.',
    SupplySideRevenue: 'Referrals, project participants, liquidators, LPs and the insurance reserve.',
  },
  breakdownMethodology: {
    Fees: feeDetails,
    UserFees: feeDetails,
    Revenue: revenueDetails,
    ProtocolRevenue: revenueDetails,
    SupplySideRevenue: {
      [referral]: 'Referrer rebates included in gross charges.',
      [project]: 'Remaining project allocation, including creators, LPs and launched-token beneficiaries.',
      [keeper]: 'Liquidator reward.',
      [lp]: 'Liquidation share paid into the market pool.',
      [reserve]: 'Liquidation and profit contributions assigned to insurance.',
    },
  },
}
export default adapter
