import { ethers } from "ethers";
import ADDRESSES from "../../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { addOneToken } from "../../helpers/prices";

// Goo Exchange (https://goo.exchange) has run its own router since 24 November 2026. The app and the front ends that
// integrate it settle every routed swap through one contract, the GooExecutor, which trades straight against the chain's
// pools. It charges no fee: the recipient gets up to the quoted amount, and whatever a fill delivers above the quote is
// sent to the router's treasury in the same transaction. Each swap logs one Swapped event with both amounts.
// The contract is not upgradeable: a second one took over from the first on 2 December 2026. Both log the same Swapped
// event and pay the same treasury, and each swap settles in only one of them, so both are counted for every window.
const EXECUTORS = [
  '0xB0e23527aABD3ae5DFAF7550E80A80aADE4CF136', // GooExecutor on Robinhood Chain, deployed at block 122202956 (24 November 2026)
  '0xa2eE20878D0B52758AaC302efBE3Be341d2C6cF1', // second GooExecutor, deployed at block 126849024 (30 November 2026)
]
const ROUTER_LIVE = 1795525189 // 2026-11-24 12:59:49 UTC: the app switched from outside aggregators to its own router
const SWAPPED = 'event Swapped(address indexed payer, address indexed recipient, address indexed partner, address tokenIn, address tokenOut, uint256 amountIn, uint256 amountOut, uint256 received, uint256 toTreasury, bytes32 orderDigest)'

// Before its own router the app compared its pools with outside aggregators and sent each trade to the best route. Its
// Nordstern routes were the ones that could be verified on-chain: Nordstern's executor paid the app's 0.1% interface fee
// to the Goo Exchange treasury in the same transaction as the trade, taken from the trade's output (in WETH when the
// output is ETH). For windows before ROUTER_LIVE that fee is still counted, so a refill reproduces the fee history. The
// trades' volume is not: Nordstern.Finance counts those trades in its own listing.
const NORDSTERN_GUARD = '0x603206D6105217DD972E4Ab30676A220CA393346' // Nordstern AggregatorGuard on Robinhood Chain (Sourcify exact match)
const TREASURY = '0xB50f029A7004f87B13CBCefb7f21c0A91CbD1bA0' // Goo Exchange treasury Safe, the interface fee recipient
const GOO = '0x6572eade9fb17f4027baf92feac222b9aa746bd0'
const NATIVE = ADDRESSES.GAS_TOKEN_2
const MAX_FEE_PERCENT = 1n // the app's fee was 0.1%; a larger transfer to the treasury is not an interface fee
const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
const AGGREGATED_TRADE = 'event AggregatedTrade(uint16 indexed id, address indexed user, address tokenIn, address tokenOut, address executor, uint256 amountIn, uint256 amountOut, uint256 minAmountOut)'
const TRANSFER = 'event Transfer(address indexed from, address indexed to, uint256 value)'

const POSITIVE_SLIPPAGE = 'Positive Slippage Captured'
const POSITIVE_SLIPPAGE_TO_TREASURY = 'Positive Slippage Captured To Treasury'
const INTERFACE_FEES = 'Interface Fees'
const INTERFACE_FEES_TO_TREASURY = 'Interface Fees To Treasury'

// native ETH legs settle in WETH, which is also the token their fee is paid in
const erc20 = (token: string) => token.toLowerCase() === NATIVE ? ADDRESSES.robinhood.WETH.toLowerCase() : token.toLowerCase()

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances()
  const dailyFees = options.createBalances()
  const dailyUserFees = options.createBalances()
  const dailyRevenue = options.createBalances()

  // the router: every swap it settles, and what it kept of each
  const swaps = await options.getLogs({ targets: EXECUTORS, eventAbi: SWAPPED })
  for (const swap of swaps) {
    const tokenIn = swap.tokenIn.toLowerCase(), tokenOut = swap.tokenOut.toLowerCase()
    // amountOut is everything the swap produced: what the recipient received plus what the router kept
    const input = { token: tokenIn, amount: swap.amountIn }, output = { token: tokenOut, amount: swap.amountOut }
    // addOneToken books the first token when it is a core asset and the second otherwise. GOO has a DefiLlama price and
    // is not a core asset, so it goes second: a swap between GOO and a token outside the core list is valued by its GOO side
    const [first, second] = tokenIn === GOO ? [output, input] : [input, output]
    addOneToken({ balances: dailyVolume, token0: first.token, amount0: first.amount, token1: second.token, amount1: second.amount })
    if (BigInt(swap.toTreasury) === 0n) continue
    dailyFees.add(tokenOut, swap.toTreasury, POSITIVE_SLIPPAGE)
    dailyRevenue.add(tokenOut, swap.toTreasury, POSITIVE_SLIPPAGE_TO_TREASURY)
  }

  if (options.fromTimestamp < ROUTER_LIVE) await addNordsternFees(options, { dailyFees, dailyUserFees, dailyRevenue })

  return { dailyVolume, dailyFees, dailyUserFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue }
}

type Balances = ReturnType<FetchOptions["createBalances"]>

// the interface fee the app's Nordstern routes paid until the router went live; their volume is Nordstern's to count
async function addNordsternFees(options: FetchOptions, { dailyFees, dailyUserFees, dailyRevenue }: Record<'dailyFees' | 'dailyUserFees' | 'dailyRevenue', Balances>) {
  const trades = await options.getLogs({ target: NORDSTERN_GUARD, eventAbi: AGGREGATED_TRADE, entireLog: true, parseLog: true })
  const tradesByTx: Record<string, any[]> = {}
  for (const trade of trades) (tradesByTx[trade.transactionHash.toLowerCase()] ??= []).push(trade)

  const feeTokens = [...new Set(trades.map((trade: any) => erc20(trade.args.tokenOut)))]
  const feeTransfers = feeTokens.length ? await options.getLogs({
    targets: feeTokens,
    eventAbi: TRANSFER,
    topics: [TRANSFER_TOPIC, null, ethers.zeroPadValue(TREASURY, 32)],
    entireLog: true,
    parseLog: true,
  }) : []

  const counted = new Set<string>()
  for (const transfer of feeTransfers) {
    const txHash = transfer.transactionHash.toLowerCase()
    const txTrades = tradesByTx[txHash]
    // a fee can only be matched to its trade when the transaction holds exactly one Nordstern trade
    if (txTrades?.length !== 1 || counted.has(txHash)) continue
    const { tokenIn, tokenOut, executor, amountIn, amountOut } = txTrades[0].args
    // the interface fee is paid in the trade's output token, by the executor that ran the trade
    if (transfer.address.toLowerCase() !== erc20(tokenOut) || transfer.args.from.toLowerCase() !== executor.toLowerCase()) continue
    const fee = BigInt(transfer.args.value)
    const grossOut = BigInt(amountOut) + fee // amountOut is net of the fee
    if (fee === 0n || fee * 100n > grossOut * MAX_FEE_PERCENT) continue
    counted.add(txHash)

    const input = { token: erc20(tokenIn), fee: BigInt(amountIn) * fee / grossOut }
    const output = { token: erc20(tokenOut), fee }
    // GOO had no DefiLlama price when these trades ran, so a fee paid in GOO goes first and is booked by the trade's other side
    const [first, second] = output.token === GOO ? [output, input] : [input, output]
    for (const [balances, label] of [[dailyFees, INTERFACE_FEES], [dailyUserFees, INTERFACE_FEES], [dailyRevenue, INTERFACE_FEES_TO_TREASURY]] as const) {
      addOneToken({ balances, token0: first.token, amount0: first.fee, token1: second.token, amount1: second.fee, label })
    }
  }
}

const methodology = {
  Volume: "Swaps settled by Goo Exchange's router on Robinhood Chain: every Swapped event of its two executor contracts, from the app and from the front ends that integrate the router. Nothing is counted before the router went live on 24 November 2026: until then the app routed through Nordstern, which counts those swaps in its own listing.",
  Fees: "The router charges no fee. When a swap fills above its quote, the recipient gets the quoted amount and the router keeps the difference, in the output token. Before 24 November 2026: the app's 0.1% interface fee on its Nordstern routes.",
  UserFees: "None on the router: a swap never delivers less than its quote allows. Before 24 November 2026: the app's 0.1% interface fee on its Nordstern routes, paid by the trader.",
  Revenue: "What the router keeps of a fill above its quote is sent to the Goo Exchange treasury in the same transaction. Before 24 November 2026: all interface fees went to the treasury.",
  ProtocolRevenue: "What the router keeps of a fill above its quote is sent to the Goo Exchange treasury in the same transaction. Before 24 November 2026: all interface fees went to the treasury.",
}

const breakdownMethodology = {
  Fees: {
    [POSITIVE_SLIPPAGE]: "The part of a routed swap's output above its quote, kept by the router. The recipient gets the quoted amount.",
    [INTERFACE_FEES]: "Until 24 November 2026: the app's 0.1% interface fee on its Nordstern routes (Nordstern encodes it in 1/65536 steps, so 0.0992%), taken from each trade's output.",
  },
  UserFees: {
    [INTERFACE_FEES]: "Until 24 November 2026: the app's 0.1% interface fee on its Nordstern routes, paid by the trader.",
  },
  Revenue: {
    [POSITIVE_SLIPPAGE_TO_TREASURY]: "Sent by the executor to the Goo Exchange treasury in the swap's own transaction.",
    [INTERFACE_FEES_TO_TREASURY]: "Until 24 November 2026: all interface fees went to the Goo Exchange treasury.",
  },
  ProtocolRevenue: {
    [POSITIVE_SLIPPAGE_TO_TREASURY]: "Sent by the executor to the Goo Exchange treasury in the swap's own transaction.",
    [INTERFACE_FEES_TO_TREASURY]: "Until 24 November 2026: all interface fees went to the Goo Exchange treasury.",
  },
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ROBINHOOD],
  start: '2026-09-27',
  methodology,
  breakdownMethodology,
}

export default adapter
