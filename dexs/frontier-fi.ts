import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";
import { isCoreAsset } from "../helpers/prices";

// Frontier Finance (frontier.fi) runs its own deployment of the Balancer v3 contracts: every pool (weighted, stable,
// Gyro E-CLP) swaps through one vault, deployed with CREATE2 at the same address on every chain.
// vault: https://etherscan.io/address/0xFF00009C1A83Ec25434522ef355b99e9a70000FF
// api: https://api.frontier.fi/graphql (same schema as the Balancer backend API)
// The vault withholds the pool's aggregate swap fee (protocol share, set by the protocol fee controller, plus the pool
// creator share) and leaves the rest in the pool for LPs. Every pool runs at a 0% aggregate fee at the time of writing,
// so all swap fees go to LPs; the shares are read on-chain so a change shows up without an adapter edit.
// Yield fees on boosted (ERC4626) pools are not counted: the vault emits no per-period yield amount and the pools run at
// a 0% aggregate yield fee.
const VAULT = '0xFF00009C1A83Ec25434522ef355b99e9a70000FF'

const events = {
  swap: 'event Swap(address indexed pool, address indexed tokenIn, address indexed tokenOut, uint256 amountIn, uint256 amountOut, uint256 swapFeePercentage, uint256 swapFeeAmount)',
  // swapFeeAmountsRaw: the swap fees an unbalanced add or remove charged, in the pool's token registration order
  added: 'event LiquidityAdded(address indexed pool, address indexed liquidityProvider, uint8 indexed kind, uint256 totalSupply, uint256[] amountsAddedRaw, uint256[] swapFeeAmountsRaw)',
  removed: 'event LiquidityRemoved(address indexed pool, address indexed liquidityProvider, uint8 indexed kind, uint256 totalSupply, uint256[] amountsRemovedRaw, uint256[] swapFeeAmountsRaw)',
}

const abis = {
  getProtocolFeeController: 'address:getProtocolFeeController',
  getPoolTokens: 'function getPoolTokens(address pool) view returns (address[] tokens)',
  // aggregateSwapFeePercentage = share of every swap fee the vault withholds (protocol + pool creator), the rest stays with LPs
  getPoolConfig: 'function getPoolConfig(address pool) view returns (tuple(tuple(bool disableUnbalancedLiquidity, bool enableAddLiquidityCustom, bool enableRemoveLiquidityCustom, bool enableDonation) liquidityManagement, uint256 staticSwapFeePercentage, uint256 aggregateSwapFeePercentage, uint256 aggregateYieldFeePercentage, uint40 tokenDecimalDiffs, uint32 pauseWindowEndTime, bool isPoolRegistered, bool isPoolInitialized, bool isPoolPaused, bool isPoolInRecoveryMode))',
  getPoolProtocolSwapFeeInfo: 'function getPoolProtocolSwapFeeInfo(address pool) view returns (uint256 feePercentage, bool isOverride)',
}

const SWAP_FEES_TO_LPS = 'Swap Fees To LPs'
const SWAP_FEES_TO_PROTOCOL = 'Swap Fees To Protocol'
const SWAP_FEES_TO_POOL_CREATORS = 'Swap Fees To Pool Creators'

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances()
  const dailyFees = options.createBalances()
  const dailyRevenue = options.createBalances()
  const dailySupplySideRevenue = options.createBalances()
  const empty = () => ({ dailyVolume, dailyFees, dailyUserFees: dailyFees.clone(), dailyRevenue, dailyProtocolRevenue: dailyRevenue.clone(), dailySupplySideRevenue })

  const swaps = await options.getLogs({ target: VAULT, eventAbi: events.swap })
  const adds = await options.getLogs({ target: VAULT, eventAbi: events.added })
  const removes = await options.getLogs({ target: VAULT, eventAbi: events.removed })
  const liquidity = [...adds, ...removes].filter((log: any) => log.swapFeeAmountsRaw.some((fee: any) => BigInt(fee) > 0n))
  if (!swaps.length && !liquidity.length) return empty()

  // fee shares are governance-set and change rarely, read them at the window end (a pool registered mid-window does not exist at the opening block)
  const pools = [...new Set([...swaps, ...liquidity].map((log: any) => log.pool.toLowerCase()))]
  const liquidityPools = [...new Set(liquidity.map((log: any) => log.pool.toLowerCase()))]
  const feeController = await options.api.call({ target: VAULT, abi: abis.getProtocolFeeController })
  const poolConfigs = await options.api.multiCall({ target: VAULT, abi: abis.getPoolConfig, calls: pools })
  const protocolSwapFees = await options.api.multiCall({ target: feeController, abi: abis.getPoolProtocolSwapFeeInfo, calls: pools })
  const poolTokens = await options.api.multiCall({ target: VAULT, abi: abis.getPoolTokens, calls: liquidityPools })
  // percentages are 18-decimal fixed point (1e18 = 100%), kept as bigint so raw amounts don't lose precision
  const ONE = 10n ** 18n
  const splits: Record<string, { protocol: bigint, creator: bigint }> = {}
  pools.forEach((pool, i) => {
    const aggregate = BigInt(poolConfigs[i].aggregateSwapFeePercentage)
    // the vault only withholds the aggregate; the protocol part of it is capped by the fee controller's rate, the remainder goes to the pool creator
    const protocolRate = BigInt(protocolSwapFees[i].feePercentage)
    const protocol = protocolRate < aggregate ? protocolRate : aggregate
    splits[pool] = { protocol, creator: aggregate - protocol }
  })
  const tokensOf: Record<string, string[]> = {}
  liquidityPools.forEach((pool, i) => { tokensOf[pool] = poolTokens[i] })

  const addFee = (pool: string, token: string, fee: bigint) => {
    if (!fee) return
    const { protocol, creator } = splits[pool]
    const protocolFee = fee * protocol / ONE
    const creatorFee = fee * creator / ONE
    dailyFees.add(token, fee, METRIC.SWAP_FEES)
    dailyRevenue.add(token, protocolFee, SWAP_FEES_TO_PROTOCOL)
    dailySupplySideRevenue.add(token, creatorFee, SWAP_FEES_TO_POOL_CREATORS)
    dailySupplySideRevenue.add(token, fee - protocolFee - creatorFee, SWAP_FEES_TO_LPS)
  }

  swaps.forEach((log: any) => {
    // swapFeeAmount is charged in tokenIn and amountIn includes it, so volume is gross of fees
    // value both legs on the priced side, converting the fee to tokenOut terms when only tokenOut is priced
    const amountIn = BigInt(log.amountIn)
    let token = log.tokenIn, volume = amountIn, fee = BigInt(log.swapFeeAmount)
    if (!isCoreAsset(options.chain, log.tokenIn) && amountIn > 0n) {
      token = log.tokenOut
      volume = BigInt(log.amountOut)
      fee = fee * volume / amountIn
    }
    dailyVolume.add(token, volume)
    addFee(log.pool.toLowerCase(), token, fee)
  })

  liquidity.forEach((log: any) => {
    const pool = log.pool.toLowerCase()
    log.swapFeeAmountsRaw.forEach((fee: any, i: number) => addFee(pool, tokensOf[pool][i], BigInt(fee)))
  })

  return empty()
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [
    // start = the day each chain's first pool was created (api.frontier.fi poolGetPools createTime)
    [CHAIN.ETHEREUM, { start: '2026-11-20' }],
    [CHAIN.BASE, { start: '2026-11-15' }],
    [CHAIN.MONAD, { start: '2026-11-24' }],
  ],
  methodology: {
    Volume: "Value of all tokens swapped through Frontier pools.",
    Fees: "Swap fees paid by traders on every swap and by LPs on every unbalanced add or remove of liquidity.",
    UserFees: "Swap fees paid by traders on every swap and by LPs on every unbalanced add or remove of liquidity.",
    Revenue: "Protocol share of swap fees, read per pool from the vault (protocol swap fee set by the protocol fee controller, 0% at the time of writing).",
    ProtocolRevenue: "Protocol share of swap fees, which goes to the Frontier protocol fee controller.",
    SupplySideRevenue: "Swap fees kept by liquidity providers, plus the pool creator fee where a pool sets one.",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.SWAP_FEES]: "Swap fees paid on every swap and on every unbalanced add or remove of liquidity.",
    },
    UserFees: {
      [METRIC.SWAP_FEES]: "Swap fees paid on every swap and on every unbalanced add or remove of liquidity.",
    },
    Revenue: {
      [SWAP_FEES_TO_PROTOCOL]: "Share of swap fees withheld by the vault for the protocol.",
    },
    ProtocolRevenue: {
      [SWAP_FEES_TO_PROTOCOL]: "Share of swap fees withheld by the vault for the protocol.",
    },
    SupplySideRevenue: {
      [SWAP_FEES_TO_LPS]: "Share of swap fees left in the pool for liquidity providers.",
      [SWAP_FEES_TO_POOL_CREATORS]: "Share of swap fees paid to pool creators.",
    },
  },
}

export default adapter
