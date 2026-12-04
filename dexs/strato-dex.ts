import { ChainApi } from "@defillama/sdk";
import ADDRESSES from "../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";

const POOL_FACTORY = "0x000000000000000000000000000000000000100a"; // constant-product Pool and StablePool
const POOL_V3_FACTORY = "0x5d630126d908b46bcf8d00bc15e591a459375809"; // concentrated-liquidity PoolV3
const USDST = "0x937efa7e3a77e20bbdbd7c0d32b6514f368c1010"; // strato-platform techdocs/build-apps/contract-addresses.md

const POOL_PAGE_SIZE = 20; // allPools(i) has no length getter and returns the zero address past the end
const STABLE_ADMIN_SHARE = 0.5; // StablePool.sol constant adminFee = 5e9 of FEE_DENOMINATOR 1e10
const STABLE_FEE_DENOMINATOR = 1e10;

// a wallet with this many swaps in one pool in a day that ends within this share of its gross position is wash trading
const WASH_MIN_SWAPS = 10;
const WASH_MAX_NET_SHARE = 0.1;

const POOL_SWAP_EVENT = "event Swap(address sender, address tokenIn, address tokenOut, uint256 amountIn, uint256 amountOut)";
const STABLE_SWAP_EVENT = "event Swap(address indexed sender, address tokenIn, address tokenOut, uint256 amountIn, uint256 amountOut)";
const V3_SWAP_EVENT = "event Swap(address sender, address recipient, int256 amount0, int256 amount1, uint256 sqrtPriceX96, uint256 liquidity, int256 tick)";

const LABEL_FEES_TO_LPS = "Token Swap Fees To LPs";
const LABEL_FEES_TO_PROTOCOL = "Token Swap Fees To Protocol";

type Rate = { fee: number; protocolShare: number };
type V3Pool = { pool: string; token0: string; token1: string; fee: number };
// position: signed pool-side change of the pool's lower-address token
type Swap = { pool: string; sender: string; token: string; amount: number; rate: Rate; position: number };

async function getPools(api: ChainApi, factory: string): Promise<string[]> {
  const pools: string[] = [];
  for (let start = 0; ; start += POOL_PAGE_SIZE) {
    const calls = Array.from({ length: POOL_PAGE_SIZE }, (_, i) => ({ params: [start + i] }));
    const page: string[] = await api.multiCall({ target: factory, abi: "function allPools(uint256) view returns (address)", calls });
    for (const pool of page.map((p) => p.toLowerCase())) {
      if (pool === ADDRESSES.null) return pools;
      pools.push(pool);
    }
  }
}

async function getFactoryPools(api: ChainApi): Promise<{ plainPools: string[]; stablePools: string[] }> {
  const pools = await getPools(api, POOL_FACTORY);
  const isStable: boolean[] = await api.multiCall({ calls: pools, abi: "bool:isStable" });
  return { plainPools: pools.filter((_, i) => !isStable[i]), stablePools: pools.filter((_, i) => isStable[i]) };
}

async function getV3Pools(api: ChainApi): Promise<V3Pool[]> {
  const pools = await getPools(api, POOL_V3_FACTORY);
  const token0s: string[] = await api.multiCall({ calls: pools, abi: "address:token0" });
  const token1s: string[] = await api.multiCall({ calls: pools, abi: "address:token1" });
  const fees: string[] = await api.multiCall({ calls: pools, abi: "uint256:fee" });
  return pools.map((pool, i) => ({ pool, token0: token0s[i].toLowerCase(), token1: token1s[i].toLowerCase(), fee: Number(fees[i]) / 1e6 }));
}

// Pool: swapFeeRate and lpSharePercent in bps, 0 means the factory default; the non-LP share goes to the FeeCollector
async function getPoolRates(api: ChainApi, pools: string[]): Promise<Record<string, Rate>> {
  if (!pools.length) return {};
  const defaultFee = Number(await api.call({ target: POOL_FACTORY, abi: "uint256:swapFeeRate" }));
  const defaultLpShare = Number(await api.call({ target: POOL_FACTORY, abi: "uint256:lpSharePercent" }));
  const fees = await api.multiCall({ calls: pools, abi: "uint256:swapFeeRate" });
  const lpShares = await api.multiCall({ calls: pools, abi: "uint256:lpSharePercent" });
  return Object.fromEntries(pools.map((pool, i) => [pool, {
    fee: (Number(fees[i]) || defaultFee) / 1e4,
    protocolShare: 1 - (Number(lpShares[i]) || defaultLpShare) / 1e4,
  }]));
}

// StablePool: fee() applies as-is only while offpegFeeMultiplier <= FEE_DENOMINATOR
async function getStableRates(api: ChainApi, pools: string[]): Promise<Record<string, Rate>> {
  if (!pools.length) return {};
  const fees = await api.multiCall({ calls: pools, abi: "uint256:fee" });
  const offpegMultipliers = await api.multiCall({ calls: pools, abi: "uint256:offpegFeeMultiplier" });
  return Object.fromEntries(pools.map((pool, i) => {
    if (Number(offpegMultipliers[i]) > STABLE_FEE_DENOMINATOR) throw new Error(`${pool} charges a dynamic fee that its Swap event does not carry`);
    return [pool, { fee: Number(fees[i]) / STABLE_FEE_DENOMINATOR, protocolShare: STABLE_ADMIN_SHARE }];
  }));
}

async function getFeeProtocols(api: ChainApi, pools: string[]): Promise<Record<string, number>> {
  if (!pools.length) return {};
  const feeProtocols = await api.multiCall({ calls: pools, abi: "uint256:feeProtocol" });
  return Object.fromEntries(pools.map((pool, i) => [pool, Number(feeProtocols[i])]));
}

// the USDST side when the pair has one, else the input side
const countedLeg = (tokenIn: string, amountIn: number, tokenOut: string, amountOut: number) =>
  tokenOut === USDST ? { token: tokenOut, amount: amountOut } : { token: tokenIn, amount: amountIn };

function eventSwap(pool: string, log: any, rate: Rate): Swap {
  const tokenIn = log.tokenIn.toLowerCase();
  const tokenOut = log.tokenOut.toLowerCase();
  const amountIn = Number(log.amountIn);
  const amountOut = Number(log.amountOut);
  const position = tokenIn < tokenOut ? amountIn : -amountOut;
  return { pool, sender: log.sender.toLowerCase(), ...countedLeg(tokenIn, amountIn, tokenOut, amountOut), rate, position };
}

// V3 amounts are pool-side signed; feeProtocol packs a 1/n protocol share per direction, 0 = none
function v3Swap(pool: V3Pool, log: any, feeProtocols: number): Swap {
  const amount0 = Number(log.amount0);
  const amount1 = Number(log.amount1);
  const zeroForOne = amount0 > 0;
  const leg = zeroForOne ? countedLeg(pool.token0, amount0, pool.token1, -amount1) : countedLeg(pool.token1, amount1, pool.token0, -amount0);
  const feeProtocol = zeroForOne ? feeProtocols % 16 : feeProtocols >> 4;
  const rate = { fee: pool.fee, protocolShare: feeProtocol ? 1 / feeProtocol : 0 };
  return { pool: pool.pool, sender: log.sender.toLowerCase(), ...leg, rate, position: amount0 };
}

// only wallets count: contract senders (routers, the gas FeeRouter) trade for many users
async function getWashTraders(options: FetchOptions, swaps: Swap[]): Promise<Set<string>> {
  const groups: Record<string, { sender: string; swaps: number; net: number; gross: number }> = {};
  for (const { pool, sender, position } of swaps) {
    const key = `${pool}|${sender}`;
    if (!groups[key]) groups[key] = { sender, swaps: 0, net: 0, gross: 0 };
    groups[key].swaps++;
    groups[key].net += position;
    groups[key].gross += Math.abs(position);
  }
  const candidates = [...new Set(Object.values(groups)
    .filter((g) => g.swaps >= WASH_MIN_SWAPS && Math.abs(g.net) <= g.gross * WASH_MAX_NET_SHARE)
    .map((g) => g.sender))];
  const toBlock = await options.getToBlock();
  const codes = await Promise.all(candidates.map((sender) => options.api.provider.getCode(sender, toBlock)));
  return new Set(candidates.filter((_, i) => codes[i] === "0x"));
}

// the sdk rejects an empty targets list
const getSwapLogs = async (options: FetchOptions, targets: string[], eventAbi: string): Promise<any[][]> =>
  targets.length ? options.getLogs({ targets, eventAbi, flatten: false }) : [];

const fetch = async (options: FetchOptions) => {
  const { api } = options;
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  // STRATO eth_call at past blocks reverts on the V3 factory's allPools; both lists only append, so read them at the latest block
  const latestApi = new ChainApi({ chain: options.chain });
  const { plainPools, stablePools } = await getFactoryPools(latestApi);
  const v3Pools = await getV3Pools(latestApi);

  // rates at the window end, only for pools that swapped
  const swaps: Swap[] = [];
  const plainLogs = await getSwapLogs(options, plainPools, POOL_SWAP_EVENT);
  const plainRates = await getPoolRates(api, plainPools.filter((_, i) => plainLogs[i].length));
  plainPools.forEach((pool, i) => plainLogs[i].forEach((log) => swaps.push(eventSwap(pool, log, plainRates[pool]))));

  const stableLogs = await getSwapLogs(options, stablePools, STABLE_SWAP_EVENT);
  const stableRates = await getStableRates(api, stablePools.filter((_, i) => stableLogs[i].length));
  stablePools.forEach((pool, i) => stableLogs[i].forEach((log) => swaps.push(eventSwap(pool, log, stableRates[pool]))));

  const v3Logs = await getSwapLogs(options, v3Pools.map((p) => p.pool), V3_SWAP_EVENT);
  const feeProtocols = await getFeeProtocols(api, v3Pools.filter((_, i) => v3Logs[i].length).map((p) => p.pool));
  v3Pools.forEach((pool, i) => v3Logs[i].forEach((log) => swaps.push(v3Swap(pool, log, feeProtocols[pool.pool]))));

  const washTraders = await getWashTraders(options, swaps);
  for (const { sender, token, amount, rate } of swaps) {
    const fee = amount * rate.fee;
    const protocolFee = fee * rate.protocolShare;
    // wash trades still pay real fees to LPs
    if (!washTraders.has(sender)) dailyVolume.add(token, amount);
    dailyFees.add(token, fee, METRIC.SWAP_FEES);
    dailySupplySideRevenue.add(token, fee - protocolFee, LABEL_FEES_TO_LPS);
    if (protocolFee > 0) dailyRevenue.add(token, protocolFee, LABEL_FEES_TO_PROTOCOL);
  }

  return { dailyVolume, dailyFees, dailyUserFees: dailyFees.clone(), dailyRevenue, dailyProtocolRevenue: dailyRevenue.clone(), dailySupplySideRevenue };
};

const methodology = {
  Volume: "Value of swaps on the STRATO DEX constant-product, StablePool and concentrated-liquidity pools, counted once on the USDST side of the trade, or on the input side when the pair has no USDST. Excludes all swaps that day by wallets detected as wash trading.",
  Fees: "Swap fees paid by traders: each pool's on-chain fee rate applied to every swap (0.3% on constant-product pools, 0.05% or 0.3% on StablePools, the pool's 0.01% to 1% tier on concentrated-liquidity pools), including swaps excluded from volume as wash trading.",
  UserFees: "Swap fees paid by traders on every STRATO DEX swap.",
  Revenue: "The protocol's share of swap fees: 30% on constant-product pools, sent to the STRATO FeeCollector treasury on each swap, and 50% on StablePools, held in the pool until withdrawn to the FeeCollector. Concentrated-liquidity pools pay all fees to LPs while their protocol fee switch is off.",
  ProtocolRevenue: "Share of swap fees for the STRATO FeeCollector treasury: 30% on constant-product pools, sent on each swap, and 50% on StablePools, held in the pool until withdrawn.",
  SupplySideRevenue: "Share of swap fees kept by liquidity providers: 70% on constant-product pools, 50% on StablePools and all of it on concentrated-liquidity pools.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.SWAP_FEES]: "Fee charged on each swap at the pool's on-chain rate.",
  },
  UserFees: {
    [METRIC.SWAP_FEES]: "Fee charged on each swap at the pool's on-chain rate.",
  },
  Revenue: {
    [LABEL_FEES_TO_PROTOCOL]: "Protocol share of swap fees for the FeeCollector treasury (0x100d): transferred on each constant-product swap, accrued in the pool and withdrawn later on StablePools.",
  },
  ProtocolRevenue: {
    [LABEL_FEES_TO_PROTOCOL]: "Protocol share of swap fees for the FeeCollector treasury (0x100d): transferred on each constant-product swap, accrued in the pool and withdrawn later on StablePools.",
  },
  SupplySideRevenue: {
    [LABEL_FEES_TO_LPS]: "Share of swap fees that stays in the pools for liquidity providers.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  // wash trading is judged from a wallet's swaps over the whole day
  pullHourly: false,
  fetch,
  chains: [CHAIN.STRATO],
  start: '2026-05-27', // coins prices USDST from 2026-05-26
  methodology,
  breakdownMethodology,
};

export default adapter;
