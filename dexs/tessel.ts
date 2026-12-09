import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";
import { isCoreAsset } from "../helpers/prices";
import { addTokensReceived } from "../helpers/token";

// Tessel is a DEX on Robinhood Chain with two pool types, both created and registered by TesselHub:
// bin pools (discrete price bins) and range pools (one price range per pool)
// hub: https://robinhoodchain.blockscout.com/address/0x75F5CcF1891167a96f338A850E3D92DeB766f38c
// source: https://github.com/TesselDev/tessel-contracts (TesselHub.sol, TesselBinPool.sol, TesselRangePool.sol)
const HUB = '0x75F5CcF1891167a96f338A850E3D92DeB766f38c'
// hub creation tx: https://robinhoodchain.blockscout.com/tx/0xb5017c16660b988dae5b15052a3e058b0984111edd836843aecdd10caf4e781f
const HUB_DEPLOY_BLOCK = 122819827
// the hub constructor sets its first fee recipient without a FeeRecipientSet event (constructor argument of the creation tx above)
const INITIAL_FEE_RECIPIENT = '0x7686F8aDE433E9028d9b9dBf768d3603CDc677F2'

// Uniswap v3 SwapRouter02 on Robinhood Chain. The Tessel app sends a swap here when Uniswap gives a better price than
// Tessel's own pools, and SwapRouter02.sweepTokenWithFee pays Tessel's fee on the output to the hub's fee recipient
// sample tx: https://robinhoodchain.blockscout.com/tx/0xf77d4b3d98bf2275a18af63d08ff4b2e0ba945bf558c388080f666d82153cdf0
const UNISWAP_SWAP_ROUTER = '0xcaf681a66d020601342297493863e78c959e5cb2'

const abis = {
  binPoolCreated: 'event BinPoolCreated(address indexed pool, address indexed tokenX, address indexed tokenY, uint16 binStep, uint24 activeId)',
  rangePoolCreated: 'event RangePoolCreated(address indexed pool, address indexed token0, address indexed token1, uint160 sqrtPriceLowX96, uint160 sqrtPriceHighX96, uint8 preset)',
  feeRecipientSet: 'event FeeRecipientSet(address recipient)',
  // firstTokenIn is named xForY in bin pools and zeroForOne in range pools; amountIn includes the fee, and the fee is charged in the input token
  binSwap: 'event Swap(address indexed sender, address indexed to, bool firstTokenIn, uint256 amountIn, uint256 amountOut, uint256 fee, uint24 activeIdAfter)',
  rangeSwap: 'event Swap(address indexed sender, address indexed to, bool firstTokenIn, uint256 amountIn, uint256 amountOut, uint256 fee, uint160 sqrtPriceAfter)',
  // share of each swap fee the pool sets aside for the protocol, in basis points (capped at 5000 in the pool)
  protocolShare: 'uint16:protocolShare',
}

const SWAP_FEES_TO_LPS = 'Swap Fees To LPs'
const SWAP_FEES_TO_PROTOCOL = 'Swap Fees To Protocol'
const ROUTE_FEES = 'Market Route Fees'
const ROUTE_FEES_TO_PROTOCOL = 'Market Route Fees To Protocol'

const BPS = 10_000n

type Pool = { pool: string, tokenA: string, tokenB: string }

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances()
  const dailyFees = options.createBalances()
  const dailyRevenue = options.createBalances()
  const dailySupplySideRevenue = options.createBalances()

  // pool list and fee recipients come from the hub's own events since its deployment
  const hubLogs = { target: HUB, fromBlock: HUB_DEPLOY_BLOCK, cacheInCloud: true }
  const binCreated = await options.getLogs({ ...hubLogs, eventAbi: abis.binPoolCreated })
  const rangeCreated = await options.getLogs({ ...hubLogs, eventAbi: abis.rangePoolCreated })
  const recipientSets = await options.getLogs({ ...hubLogs, eventAbi: abis.feeRecipientSet })

  const binPools: Pool[] = binCreated.map((log: any) => ({ pool: log.pool, tokenA: log.tokenX, tokenB: log.tokenY }))
  const rangePools: Pool[] = rangeCreated.map((log: any) => ({ pool: log.pool, tokenA: log.token0, tokenB: log.token1 }))

  const addSwaps = async (pools: Pool[], eventAbi: string) => {
    if (!pools.length) return
    const targets = pools.map((p) => p.pool)
    // the protocol share is set by the hub owner and changes rarely, read it at the window end (a pool created mid-window does not exist at the opening block)
    const shares = await options.api.multiCall({ abi: abis.protocolShare, calls: targets })
    const logs: any[][] = await options.getLogs({ targets, eventAbi, flatten: false })

    logs.forEach((poolLogs, i) => {
      const { tokenA, tokenB } = pools[i]
      const share = BigInt(shares[i])
      poolLogs.forEach((log: any) => {
        const [tokenIn, tokenOut] = log.firstTokenIn ? [tokenA, tokenB] : [tokenB, tokenA]
        const amountIn = BigInt(log.amountIn)
        let token = tokenIn, volume = amountIn, fee = BigInt(log.fee)
        // value the swap on its priced side: when only the output token is a core asset, restate the gross input and the fee in output terms at the swap's own rate
        if (!isCoreAsset(options.chain, tokenIn) && isCoreAsset(options.chain, tokenOut) && amountIn > fee) {
          const amountOut = BigInt(log.amountOut)
          token = tokenOut
          volume = amountOut * amountIn / (amountIn - fee)
          fee = volume - amountOut
        }
        dailyVolume.add(token, volume)
        if (!fee) return

        const protocolFee = fee * share / BPS
        dailyFees.add(token, fee, METRIC.SWAP_FEES)
        dailyRevenue.add(token, protocolFee, SWAP_FEES_TO_PROTOCOL)
        dailySupplySideRevenue.add(token, fee - protocolFee, SWAP_FEES_TO_LPS)
      })
    })
  }

  await addSwaps(binPools, abis.binSwap)
  await addSwaps(rangePools, abis.rangeSwap)

  // Swaps the app routes through Uniswap v3 are Uniswap's volume, not Tessel's, so only Tessel's fee on them is counted:
  // token transfers from SwapRouter02 to every address that has been the hub's fee recipient, in the tokens Tessel pools trade.
  // Not counted: route fees paid in native ETH (ETH-out swaps before 2026-11-28), which leave no transfer log
  const recipients = [...new Set([INITIAL_FEE_RECIPIENT, ...recipientSets.map((log: any) => log.recipient)].map((a) => a.toLowerCase()))]
  const tokens = [...new Set([...binPools, ...rangePools].flatMap((p) => [p.tokenA, p.tokenB]).map((a) => a.toLowerCase()))]
  if (tokens.length) {
    const routeFees = await addTokensReceived({ options, tokens, targets: recipients, fromAddressFilter: UNISWAP_SWAP_ROUTER })
    dailyFees.addBalances(routeFees, ROUTE_FEES)
    dailyRevenue.addBalances(routeFees, ROUTE_FEES_TO_PROTOCOL)
  }

  // Revenue is not split into protocol and holders revenue yet: since 2026-11-30 (block 126693623) the hub's fee recipient is the
  // TesselBuyback contract (0xa14F3beB6A4762B494529Ae6Aa877cD69Da82e9D), which had not executed a buy when this adapter was written

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailySupplySideRevenue,
  }
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ROBINHOOD],
  start: '2026-11-25', // TesselHub deployment
  methodology: {
    Volume: "Value of all tokens swapped in Tessel bin pools and range pools. Swaps the Tessel app routes through Uniswap v3 are not included.",
    Fees: "Swap fees paid by traders on every swap in a Tessel pool, plus the fee Tessel charges on swaps its app routes through Uniswap v3.",
    UserFees: "Swap fees paid by traders on every swap in a Tessel pool, plus the fee Tessel charges on swaps its app routes through Uniswap v3.",
    Revenue: "The protocol share of swap fees, read from each pool (20% at launch), plus all of the fee Tessel charges on swaps routed through Uniswap v3.",
    SupplySideRevenue: "Swap fees kept by liquidity providers, which is every swap fee minus the protocol share.",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.SWAP_FEES]: "Swap fees paid by traders on every swap in a Tessel bin pool or range pool.",
      [ROUTE_FEES]: "Fee Tessel charges on the output of swaps its app routes through Uniswap v3 (0.1% until 2026-12-01, 0.5% since).",
    },
    UserFees: {
      [METRIC.SWAP_FEES]: "Swap fees paid by traders on every swap in a Tessel bin pool or range pool.",
      [ROUTE_FEES]: "Fee Tessel charges on the output of swaps its app routes through Uniswap v3 (0.1% until 2026-12-01, 0.5% since).",
    },
    Revenue: {
      [SWAP_FEES_TO_PROTOCOL]: "Share of each swap fee the pool sets aside for the protocol.",
      [ROUTE_FEES_TO_PROTOCOL]: "All of the fee on swaps routed through Uniswap v3, paid to the hub's fee recipient.",
    },
    SupplySideRevenue: {
      [SWAP_FEES_TO_LPS]: "Share of each swap fee left in the pool for liquidity providers.",
    },
  },
}

export default adapter
