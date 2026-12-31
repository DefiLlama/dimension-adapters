import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { queryAllium } from "../../helpers/allium";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import ADDRESSES from '../../helpers/coreAssets.json';

// cro.trade (https://cro.trade) charges a flat 0.9% on every spot trade it routes on Cronos.
// It is a compile-time constant in every router below (FEE_NUMERATOR = 90 / FEE_DENOMINATOR = 10000,
// FEE_BPS = 90 in the newer contracts), with no tiers or discounts. Each trade emits exactly one fee
// event, also on multihop and split routes, which emit no Swap event at all. So the fee events are the
// one log present on every route, and volume = fee / 0.9% counts each user trade once (taker side),
// however many pool legs the route used.
const FEE_NUMERATOR = 90n
const FEE_DENOMINATOR = 10000n

// CronusBurner: immutable fee sink since 2026-09-22. Every fee it receives is spent buying CRONUS on VVS
// and burning it.
const CRONUS_BURNER = '0x7896c1ce422a2075735375ae916d80a309f453d9'
// cro.trade fee wallet (EOA) used before the burner. Fee receiver of every router deployed before
// 2026-09-22 (feeReceiver() on each), also checked by balance diff on the TG bot and UniversalDexTrader
// trades, whose events do not name a receiver.
const TREASURY = '0x008adf65b8c404e8bba73f18671306066643761f'

const ABI = {
  // CroTradeRouter family (v4/v5/v6c/v7/v9/v10), FOT routers v2/v3/v4, RouterV3Pro v1/v2
  FeeCollected: 'event FeeCollected(address indexed token, uint256 amount, address indexed receiver)',
  // CroTradePackLPRouter: fee is always native CRO
  PackFeeCollected: 'event FeeCollected(uint256 amount, address indexed receiver)',
  // PuushSellRouter: fee is native CRO, receiver read from feeReceiver()
  PuushSold: 'event Sold(address indexed seller, address indexed coin, address indexed main, uint256 amountIn, uint256 croOut, uint256 fee)',
  // TG bot router: fee is native CRO, sent to TREASURY
  TgTradeExecuted: 'event TradeExecuted(address indexed user, address indexed token, string dex, bool isBuy, uint256 amountIn, uint256 amountOut, uint256 fee)',
  // TradingVaultV4 (signless, March 2026): fee is native CRO, sent to TREASURY (feeReceiver())
  VaultTradeExecuted: 'event TradeExecuted(address indexed user, address indexed token, bool isBuy, uint256 amountIn, uint256 amountOut, uint256 fee)',
  VaultBondingTradeExecuted: 'event BondingTradeExecuted(address indexed user, address indexed token, address indexed bonding, bool isBuy, uint256 amountIn, uint256 amountOut, uint256 fee)',
  // UniversalDexTrader (signless): fee is native CRO, sent to TREASURY
  UdtTokensBought: 'event TokensBought(address indexed user, address indexed token, address indexed bonding, uint256 croIn, uint256 tokensOut, uint256 fee)',
  UdtTokensSold: 'event TokensSold(address indexed user, address indexed token, address indexed bonding, uint256 tokensIn, uint256 croOut, uint256 fee)',
  // Cronos Launch trade accounts: one EIP-1167 clone per user, created by the factory. Fee is native CRO
  // to the immutable FEE_RECEIVER = CRONUS_BURNER (FEE_BPS = 90).
  AccountCreated: 'event AccountCreated(address indexed owner, address indexed account)',
  AccountBought: 'event Bought(address indexed token, uint256 croIn, uint256 fee, uint256 tokensOut)',
  AccountSold: 'event Sold(address indexed token, uint256 tokensIn, uint256 croOut, uint256 fee)',
}

// Every router the cro.trade app has sent trades through since launch (2026-03-04), with its creation
// date. Source: the app's deployment records and its backend router allowlist. Event topics were checked
// against each contract's deployed bytecode.
const FEE_COLLECTED_ROUTERS: Record<string, string> = {
  '0x07a383e7833b15d9b1f8bab808255b02bb5a8116': '2026-02-22', // CroTradeRouter v6c, used until 2026-03-04
  '0x76a95ad35f05a40c1da551feae61f00d1379d825': '2026-03-04', // CroTradeRouter v4 (fulcrom fix), 2026-03-04
  '0xa68eb1e3f93bd340205a3e1e03e2a34857219e22': '2026-03-04', // CroTradeRouter v5, 2026-03-04 to 2026-03-06
  '0xb35e8d1e6b64b070fe443205a6b8ea791c62b902': '2026-03-06', // CroTradeRouter v7, 2026-03-06 to 2026-04-02
  '0x96558e33256ce89396439bb0ab9fb784a6ef3018': '2026-04-02', // CroTradeRouterV9, 2026-04-02 to 2026-09-22
  '0xc3e7e9e4e0923c057f1801a985eeb9b6ccffec60': '2026-09-22', // CroTradeRouterV10, fee receiver = CRONUS_BURNER (immutable)
  '0x8d0131f98e29b458d5bbe01c24e7b5adfb30f2cb': '2026-12-30', // CroTradeRouterV11, fee receiver = CRONUS_BURNER (immutable)
  '0x2ce77a0148afec3112575f870dbd5592137c946a': '2026-03-07', // CroTradeRouterV2 (fee-on-transfer tokens)
  '0xf684a11e6caaec0fcd95da7f8bfce5401a3ea91c': '2026-03-11', // CroTradeRouterV3 (fee-on-transfer tokens), until 2026-09-22
  '0xf19a90a0e47ded86f9cdc4e8021b54bfabcc62f9': '2026-09-22', // CroTradeFotRouterV4, fee receiver = CRONUS_BURNER
  '0xb91644a87bb5f6d7e108a81a517ab1e5a53b43b0': '2026-03-03', // RouterV3ProV2
  '0xfea27f828d0da5a470529d3dd67f0f1a46400985': '2025-11-01', // RouterV3Pro v1
}
const PACK_LP_ROUTER = { address: '0x8749dca7101afcc242668163e57fb1bd862f619f', start: '2026-03-09' }
const PUUSH_SELL_ROUTER = { address: '0xa405b9a29fb24c9c6341a1fd7f59a7fa6a36eeae', start: '2026-08-24' }
const TG_BOT_ROUTER = { address: '0x28d373d407acd655bc1e2922bc4a299ef6f70f0b', start: '2025-09-13' }
const TRADING_VAULT = { address: '0x53c92672a0467a0eedb0ee84e93d7bdabaf6d91f', start: '2026-03-04' }
const UNIVERSAL_DEX_TRADER = { address: '0xb1e1fd27461684a2fdb620b2d8659f664f856816', start: '2025-07-31' }
// Cronos Launch trade-account factories: the first one ran 2026-10-01 21:20-22:19 UTC and was replaced
// by the second; accounts opened by either keep trading.
const CL_ACCOUNT_FACTORIES = [
  { address: '0x6467ec796b3f6e5ce38fd0ba98dc0ca36aa8e8f3', start: '2026-10-01', deployBlock: 97356646 },
  { address: '0x35fb1161d23e1e592dfab6b4d848c13c4874da42', start: '2026-10-01', deployBlock: 97363789 },
]

const LABELS = {
  Fees: METRIC.TRADING_FEES,
  ToRevShare: 'Trading Fees To CRONUS Revenue Share',
  ToBuyback: 'Trading Fees To CRONUS Buyback And Burn',
  Buyback: METRIC.TOKEN_BUY_BACK,
  RevShare: 'CRONUS Holders Revenue Share',
}

// Robinhood Chain (since 2026-11-01): cro.trade's own routers. Every trade emits one Traded event; the fee is taken
// on the ETH/WETH/USDG side (the input of a buy, the output of a sell) and swept to the RH revenue wallet, which
// sends it to the CronusBurner on Cronos (buyback and burn).
const RH_ROUTERS = [
  '0x91e2e94bfc604836e208fe8ded09bd863d8a15e4', // CroTradeRouterRH, 2026-11-01
  '0x67703604015fecced592788923877f50e8f675d4', // CroTradeRouterRH2, 2026-11-04
  '0xbc6a1cc638da0273199f5fe5852845364ddb9373', // CroTradeRouterRH3, 2026-11-10 (sales paid out in ETH)
  '0xc4792c3f2a993886d29b7dc699b70b683121e7de', // CroTradeRouterRH4, 2026-12-30 (unified packed router)
]
const RH_NATIVE = ADDRESSES.null
// lowercased: the Traded event's token addresses are compared lowercased below
const RH_BASES = new Set([
  RH_NATIVE,
  ADDRESSES.robinhood.WETH,
  ADDRESSES.robinhood.USDG,
].map((a) => a.toLowerCase()))
const RH_TRADED = 'event Traded(address indexed trader, address indexed tokenIn, address indexed tokenOut, uint256 amountIn, uint256 amountOut, uint256 fee)'

const toTs = (date: string) => Math.floor(Date.parse(`${date}T00:00:00Z`) / 1000)

const fetchRobinhood = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances()
  const dailyFees = options.createBalances()
  const logs = await options.getLogs({ targets: RH_ROUTERS, eventAbi: RH_TRADED })
  for (const l of logs) {
    const tokenIn = String(l.tokenIn).toLowerCase()
    const tokenOut = String(l.tokenOut).toLowerCase()
    // volume is the ETH/WETH/USDG side before our fee: what a buy paid in, what a sell got out
    const inIsBase = RH_BASES.has(tokenIn)
    const base = inIsBase ? tokenIn : tokenOut
    if (!RH_BASES.has(base)) continue
    const fee = BigInt(l.fee)
    const volume = inIsBase ? BigInt(l.amountIn) : BigInt(l.amountOut) + fee
    const add = (b: any, value: bigint, label?: string) => base === RH_NATIVE ? b.addGasToken(value, label) : b.add(base, value, label)
    add(dailyVolume, volume)
    add(dailyFees, fee, LABELS.Fees)
  }
  const dailyRevenue = options.createBalances()
  const dailyHoldersRevenue = options.createBalances()
  dailyRevenue.add(dailyFees.clone(), LABELS.ToBuyback)
  dailyHoldersRevenue.add(dailyFees.clone(), LABELS.Buyback)
  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailyProtocolRevenue: options.createBalances(),
    dailyHoldersRevenue,
  }
}

// Solana (since 2026-11-18): no contract of ours. cro.trade pays the network fee of every app trade from SOL_PAYER (the
// transaction's fee payer, `signer` in Allium) and the trade sends cro.trade's fee to SOL_FEE_OWNER as its own transfer.
// The same wallet also receives account-rent charges and send fees, so the transfers into it are not all trading fees:
// a trade is a dex trade in a transaction we paid for that also pays SOL_FEE_OWNER, counted once (its largest leg), and
// the fee is the flat rate on that volume.
const SOL_PAYER = 'BA1h3Vw1jiud1EXGCo3FvEMSRBZhkBKLgBx7BjpZnd8N'
const SOL_FEE_OWNER = 'C9gaooyoWVFPRqkm5pCkxXdyfLo1znAMvkyZqhvVhL9h'

const fetchSolana = async (options: FetchOptions) => {
  const timeRange = `block_timestamp >= TO_TIMESTAMP_NTZ(${options.startTimestamp}) AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp})`
  const rows = await queryAllium(`
    WITH fee_txns AS (
      SELECT DISTINCT txn_id
      FROM solana.assets.transfers
      WHERE ${timeRange}
        AND to_address = '${SOL_FEE_OWNER}'
        AND signer = '${SOL_PAYER}'
    ),
    trades AS (
      SELECT t.txn_id, t.usd_amount
      FROM solana.dex.trades t
      JOIN fee_txns f ON t.txn_id = f.txn_id
      WHERE ${timeRange}
        AND t.signer = '${SOL_PAYER}'
      QUALIFY ROW_NUMBER() OVER (PARTITION BY t.txn_id ORDER BY t.usd_amount DESC) = 1
    )
    SELECT COALESCE(SUM(usd_amount), 0) AS volume FROM trades
  `)
  const volume = Number(rows[0]?.volume ?? 0)
  const fee = volume * Number(FEE_NUMERATOR) / Number(FEE_DENOMINATOR)
  const dailyVolume = options.createBalances()
  const dailyFees = options.createBalances()
  const dailyRevenue = options.createBalances()
  const dailyHoldersRevenue = options.createBalances()
  dailyVolume.addUSDValue(volume)
  dailyFees.addUSDValue(fee, LABELS.Fees)
  dailyRevenue.addUSDValue(fee, LABELS.ToBuyback)
  dailyHoldersRevenue.addUSDValue(fee, LABELS.Buyback)
  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailyProtocolRevenue: options.createBalances(),
    dailyHoldersRevenue,
  }
}

const fetch = async (options: FetchOptions) => {
  if (options.chain === CHAIN.ROBINHOOD) return fetchRobinhood(options)
  if (options.chain === CHAIN.SOLANA) return fetchSolana(options)
  const { createBalances, getLogs, endTimestamp } = options
  const dailyVolume = createBalances()
  const dailyFees = createBalances()
  const dailyRevenue = createBalances()
  const dailyProtocolRevenue = createBalances()
  const dailyHoldersRevenue = createBalances()

  const live = (start: string) => toTs(start) < endTimestamp

  // token = undefined means native CRO
  const addFee = (token: string | undefined, fee: any, receiver: string) => {
    const amount = BigInt(fee)
    if (amount === 0n) return
    const volume = amount * FEE_DENOMINATOR / FEE_NUMERATOR
    const add = (b: any, value: bigint, label?: string) => token ? b.add(token, value, label) : b.addGasToken(value, label)
    add(dailyVolume, volume)
    add(dailyFees, amount, LABELS.Fees)
    if (receiver.toLowerCase() === CRONUS_BURNER) {
      add(dailyRevenue, amount, LABELS.ToBuyback)
      add(dailyHoldersRevenue, amount, LABELS.Buyback)
    } else {
      // until 2026-09-22 the fee wallet bought CRONUS and distributed 100% of it to holders
      add(dailyRevenue, amount, LABELS.ToRevShare)
      add(dailyHoldersRevenue, amount, LABELS.RevShare)
    }
  }

  const routers = Object.keys(FEE_COLLECTED_ROUTERS).filter((r) => live(FEE_COLLECTED_ROUTERS[r]))
  if (routers.length) {
    const logs = await getLogs({ targets: routers, eventAbi: ABI.FeeCollected })
    logs.forEach((l: any) => addFee(l.token, l.amount, l.receiver))
  }

  if (live(PACK_LP_ROUTER.start)) {
    const logs = await getLogs({ target: PACK_LP_ROUTER.address, eventAbi: ABI.PackFeeCollected })
    logs.forEach((l: any) => addFee(undefined, l.amount, l.receiver))
  }

  if (live(PUUSH_SELL_ROUTER.start)) {
    const logs = await getLogs({ target: PUUSH_SELL_ROUTER.address, eventAbi: ABI.PuushSold })
    if (logs.length) {
      // settable by the owner: TREASURY until 2026-09-22, CRONUS_BURNER after
      const receiver = await options.fromApi.call({ target: PUUSH_SELL_ROUTER.address, abi: 'address:feeReceiver' })
      logs.forEach((l: any) => addFee(undefined, l.fee, receiver))
    }
  }

  if (live(TG_BOT_ROUTER.start)) {
    const logs = await getLogs({ target: TG_BOT_ROUTER.address, eventAbi: ABI.TgTradeExecuted })
    logs.forEach((l: any) => addFee(undefined, l.fee, TREASURY))
  }

  if (live(TRADING_VAULT.start)) {
    const trades = await getLogs({ target: TRADING_VAULT.address, eventAbi: ABI.VaultTradeExecuted })
    const bondingTrades = await getLogs({ target: TRADING_VAULT.address, eventAbi: ABI.VaultBondingTradeExecuted })
    trades.concat(bondingTrades).forEach((l: any) => addFee(undefined, l.fee, TREASURY))
  }

  if (live(UNIVERSAL_DEX_TRADER.start)) {
    const buys = await getLogs({ target: UNIVERSAL_DEX_TRADER.address, eventAbi: ABI.UdtTokensBought })
    const sells = await getLogs({ target: UNIVERSAL_DEX_TRADER.address, eventAbi: ABI.UdtTokensSold })
    buys.concat(sells).forEach((l: any) => addFee(undefined, l.fee, TREASURY))
  }

  const factories = CL_ACCOUNT_FACTORIES.filter((f) => live(f.start))
  if (factories.length) {
    const created = await getLogs({
      targets: factories.map((f) => f.address),
      eventAbi: ABI.AccountCreated,
      fromBlock: Math.min(...factories.map((f) => f.deployBlock)),
      cacheInCloud: true,
    })
    const accounts = new Set<string>(created.map((l: any) => String(l.account).toLowerCase()))
    if (accounts.size) {
      // One query per event for the whole chain, filtered to our accounts here. Passing the accounts as targets sent
      // one eth_getLogs per account and event (thousands of requests a run, growing with every new account).
      for (const eventAbi of [ABI.AccountBought, ABI.AccountSold]) {
        const logs = await getLogs({ eventAbi, noTarget: true, entireLog: true, parseLog: true })
        for (const l of logs) {
          if (accounts.has(String(l.address).toLowerCase())) addFee(undefined, l.args.fee, CRONUS_BURNER)
        }
      }
    }
  }

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailyProtocolRevenue,
    dailyHoldersRevenue,
  }
}

const methodology = {
  Volume: 'Total USD value of the spot trades people make through cro.trade on Cronos, Robinhood Chain and Solana (DEX swaps and launchpad trades), counting each trade once even when it is routed through several pools. A trade counts when it pays a fee to cro.trade.',
  Fees: "Every trading fee cro.trade users pay on spot trades routed through cro.trade on Cronos, Robinhood Chain and Solana, measured from the fee each trade pays on-chain (on Solana, from the volume of the trades that pay it). Trades whose fee leaves no on-chain event are not included, so the figure is a floor.",
  UserFees: "Every trading fee cro.trade users pay on spot trades routed through cro.trade on Cronos, Robinhood Chain and Solana.",
  Revenue: 'All trading fees; no share goes to liquidity providers.',
  ProtocolRevenue: 'None, all trading fees go to CRONUS holders.',
  HoldersRevenue: 'All trading fees go to CRONUS holders through buybacks: distributed to holders before 2026-09-22, burned since.',
}

const breakdownMethodology = {
  Fees: {
    [LABELS.Fees]: 'Trading fees paid by users on cro.trade spot trades.',
  },
  UserFees: {
    [LABELS.Fees]: 'Trading fees paid by users on cro.trade spot trades.',
  },
  Revenue: {
    [LABELS.ToRevShare]: 'Trading fees used for CRONUS buybacks distributed to holders (before 2026-09-22).',
    [LABELS.ToBuyback]: 'Trading fees used for CRONUS buybacks that are burned (since 2026-09-22).',
  },
  HoldersRevenue: {
    [LABELS.RevShare]: 'CRONUS bought back and distributed to holders (before 2026-09-22).',
    [LABELS.Buyback]: 'CRONUS bought back and burned (since 2026-09-22).',
  },
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  dependencies: [Dependencies.ALLIUM],
  fetch,
  adapter: {
    [CHAIN.CRONOS]: { start: '2026-03-04' },
    [CHAIN.ROBINHOOD]: { start: '2026-11-01' },
    [CHAIN.SOLANA]: { start: '2026-11-18' },
  },
  methodology,
  breakdownMethodology,
}

export default adapter
