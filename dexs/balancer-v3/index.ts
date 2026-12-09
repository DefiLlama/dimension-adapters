import { ChainApi } from "@defillama/sdk";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { addOneToken } from "../../helpers/prices";

const chainStarts: Record<string, string> = {
  [CHAIN.ETHEREUM]: '2024-12-05',
  [CHAIN.XDAI]: '2024-12-05',
  [CHAIN.ARBITRUM]: '2025-01-22',
  [CHAIN.OPTIMISM]: '2025-04-02',
  [CHAIN.AVAX]: '2025-04-10',
  [CHAIN.BASE]: '2025-01-22',
  [CHAIN.HYPERLIQUID]: '2025-06-19',
  [CHAIN.PLASMA]: '2025-09-13',
  [CHAIN.MONAD]: '2026-01-14',
};

const V3_VAULT = '0xbA1333333333a1BA1108E8412f11850A5C319bA9'
const DEFAULT_PROTOCOL_YIELD_FEE = 0.1
// yield capture above 1% of the token pool balance per window means a broken rate provider or a
// rebasing token gone wild (e.g. the collapsed Stream xUSD-vgUSDC pool), skip those
const MAX_YIELD_RATE = 0.01

const TOKENOMICS_REVAMP_DATE = "2026-04-23";

const abis = {
  swap: 'event Swap(address indexed pool, address indexed tokenIn, address indexed tokenOut, uint256 amountIn, uint256 amountOut, uint256 swapFeePercentage, uint256 swapFeeAmount)',
  liquidityAdded: 'event LiquidityAdded(address indexed pool, address indexed liquidityProvider, uint8 indexed kind, uint256 totalSupply, uint256[] amountsAddedRaw, uint256[] swapFeeAmountsRaw)',
  liquidityRemoved: 'event LiquidityRemoved(address indexed pool, address indexed liquidityProvider, uint8 indexed kind, uint256 totalSupply, uint256[] amountsRemovedRaw, uint256[] swapFeeAmountsRaw)',
  getPoolTokenInfo: 'function getPoolTokenInfo(address pool) view returns (address[] tokens, tuple(uint8 tokenType, address rateProvider, bool paysYieldFees)[] tokenInfo, uint256[] balancesRaw, uint256[] lastBalancesLiveScaled18)',
  getAggregateYieldFeeAmount: 'function getAggregateYieldFeeAmount(address pool, address token) view returns (uint256)',
  getPoolProtocolYieldFeeInfo: 'function getPoolProtocolYieldFeeInfo(address pool) view returns (uint256 feePercentage, bool isOverride)',
}

async function fetch(options: FetchOptions) {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyUserFees = options.createBalances();

  const dailyRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const HOLDERS_SHARE_OF_PROTOCOL = options.dateString >= TOKENOMICS_REVAMP_DATE ? 0 : 0.825;
  const LP_SHARE_OF_SWAP_FEES = options.dateString >= TOKENOMICS_REVAMP_DATE ? 0.75 : 0.5;

  const addSwapFee = (token: string, amount: any) => {
    const swapFee = Number(amount)
    if (!(swapFee > 0)) return;
    dailyFees.add(token, swapFee, METRIC.SWAP_FEES);
    dailyUserFees.add(token, swapFee, METRIC.SWAP_FEES);
    dailySupplySideRevenue.add(token, swapFee * LP_SHARE_OF_SWAP_FEES, METRIC.SWAP_FEES);
    dailyRevenue.add(token, swapFee * (1 - LP_SHARE_OF_SWAP_FEES), METRIC.SWAP_FEES);
    dailyHoldersRevenue.add(token, swapFee * (1 - LP_SHARE_OF_SWAP_FEES) * HOLDERS_SHARE_OF_PROTOCOL, METRIC.SWAP_FEES);
    dailyProtocolRevenue.add(token, swapFee * (1 - LP_SHARE_OF_SWAP_FEES) * (1 - HOLDERS_SHARE_OF_PROTOCOL), METRIC.SWAP_FEES);
  }

  const fromBlock = await options.getFromBlock()
  const [swaps, liquidityAdds, liquidityRemoves] = await Promise.all([
    options.getLogs({ target: V3_VAULT, eventAbi: abis.swap }),
    options.getLogs({ target: V3_VAULT, eventAbi: abis.liquidityAdded }),
    options.getLogs({ target: V3_VAULT, eventAbi: abis.liquidityRemoved }),
  ])
  const liquidityEvents = [...liquidityAdds, ...liquidityRemoves]

  swaps.forEach((swap: any) => {
    addOneToken({ chain: options.chain, balances: dailyVolume, token0: swap.tokenIn, amount0: swap.amountIn, token1: swap.tokenOut, amount1: swap.amountOut })
    addSwapFee(swap.tokenIn, swap.swapFeeAmount)
  })

  const pools: string[] = [...new Set([...swaps, ...liquidityEvents].map((e: any) => e.pool))]
  const poolInfos = await options.toApi.multiCall({ target: V3_VAULT, abi: abis.getPoolTokenInfo, calls: pools })
  const poolTokens: Record<string, string[]> = {}
  pools.forEach((pool, i) => poolTokens[pool] = poolInfos[i].tokens)

  // unbalanced liquidity adds/removes pay the swap fee on the swapped part
  liquidityEvents.forEach((e: any) => e.swapFeeAmountsRaw.forEach((fee: any, i: number) => addSwapFee(poolTokens[e.pool][i], fee)))

  // the vault books its yield fee cut (protocol + pool creator) only when a pool is touched,
  // so pools without swaps or liquidity events in the window accrue nothing
  const yieldTokens: { pool: string, token: string, balance: number }[] = []
  poolInfos.forEach((info: any, i: number) => info.tokens.forEach((token: string, j: number) => {
    if (info.tokenInfo[j].paysYieldFees) yieldTokens.push({ pool: pools[i], token, balance: Number(info.balancesRaw[j]) })
  }))
  const yieldFeeCalls = yieldTokens.map(({ pool, token }) => ({ params: [pool, token] }))
  const openingApi = new ChainApi({ chain: options.chain, block: fromBlock - 1 })
  const [openingYieldFees, closingYieldFees] = await Promise.all([openingApi, options.toApi].map(api =>
    api.multiCall({ target: V3_VAULT, abi: abis.getAggregateYieldFeeAmount, calls: yieldFeeCalls, permitFailure: true })
  ))

  const yieldDeltas = yieldTokens
    .map((yieldToken, i) => {
      const opening = Number(openingYieldFees[i] ?? 0)
      const closing = Number(closingYieldFees[i] ?? 0)
      // fee collection resets the vault amount to 0
      return { ...yieldToken, delta: closing >= opening ? closing - opening : closing }
    })
    .filter(i => i.delta > 0)

  if (yieldDeltas.length) {
    const feeController = await options.toApi.call({ target: V3_VAULT, abi: 'address:getProtocolFeeController' })
    const yieldFeeInfos = await options.toApi.multiCall({
      target: feeController,
      abi: abis.getPoolProtocolYieldFeeInfo,
      calls: yieldDeltas.map(i => i.pool),
      permitFailure: true,
    })

    yieldDeltas.forEach(({ token, delta, balance }, index) => {
      const yieldFeeRate = yieldFeeInfos[index] ? Number(yieldFeeInfos[index].feePercentage) / 1e18 : DEFAULT_PROTOCOL_YIELD_FEE
      const yieldCaptured = delta / (yieldFeeRate > 0 ? yieldFeeRate : DEFAULT_PROTOCOL_YIELD_FEE)
      if (yieldCaptured > balance * MAX_YIELD_RATE) return;
      dailyFees.add(token, yieldCaptured, METRIC.ASSETS_YIELDS);
      dailySupplySideRevenue.add(token, yieldCaptured * 0.9, METRIC.ASSETS_YIELDS); // 90% of yield capture goes to the supply side
      dailyRevenue.add(token, yieldCaptured * 0.1, METRIC.ASSETS_YIELDS);
      dailyHoldersRevenue.add(token, yieldCaptured * 0.1 * HOLDERS_SHARE_OF_PROTOCOL, METRIC.ASSETS_YIELDS);
      dailyProtocolRevenue.add(token, yieldCaptured * 0.1 * (1 - HOLDERS_SHARE_OF_PROTOCOL), METRIC.ASSETS_YIELDS);
    })
  }

  return {
    dailyFees,
    dailyUserFees,
    dailyVolume,
    dailyRevenue,
    dailyProtocolRevenue,
    dailyHoldersRevenue,
    dailySupplySideRevenue,
  };
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: Object.entries(chainStarts).map(([chain, start]) => [chain, { start }]),
  methodology: {
    Fees: "Fees earned from all the trades and yields.",
    UserFees: "Fees earned from all the trades.",
    Revenue:
      "Revenue earned by the protocol and holders, which is 25% ( 50 % before 2026-04-23 ) of the trade fees and 10% of the yield capture.",
    ProtocolRevenue:
      "Revenue earned by the protocol, which is 25% ( 8.75% before 2026-04-23 ) of the trade fees and 10% of the yield capture.",
    HoldersRevenue:
      "Portion of protocol revenue distributed to token holders (e.g., veBAL/BAL) (82.5 % of revenue before 2026-04-23, 0 % of revenue after )",
    SupplySideRevenue:
      "Revenue earned by the supply side, which is 90% of the yield capture and 75% ( 50 % before 2026-04-23 ) of the fees.",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.SWAP_FEES]: "Swap fees paid by users from all trades.",
      [METRIC.ASSETS_YIELDS]: "Yields captured from all assets in liquidity pools.",
    },
    UserFees: {
      [METRIC.SWAP_FEES]: "Swap fees paid by users from all trades.",
    },
    Revenue: {
      [METRIC.SWAP_FEES]: "Protocol + holders share of swap fees (25%, 50% before 2026-04-23).",
      [METRIC.ASSETS_YIELDS]: "10% of yield capture taken as protocol + holders revenue.",
    },
    ProtocolRevenue: {
      [METRIC.SWAP_FEES]: "Protocol treasury share of swap fees.",
      [METRIC.ASSETS_YIELDS]: "Protocol treasury share of yield capture.",
    },
    HoldersRevenue: {
      [METRIC.SWAP_FEES]: "veBAL/BAL holders share of swap fees (0% after 2026-04-23).",
      [METRIC.ASSETS_YIELDS]: "veBAL/BAL holders share of yield capture (0% after 2026-04-23).",
    },
    SupplySideRevenue: {
      [METRIC.SWAP_FEES]: "LP share of swap fees (75%, 50% before 2026-04-23).",
      [METRIC.ASSETS_YIELDS]: "90% of yield capture distributed to LPs.",
    },
  },
};

export default adapter;
