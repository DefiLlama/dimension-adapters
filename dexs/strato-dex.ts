import { ChainApi } from "@defillama/sdk";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";

const POOL_FACTORY = "0x000000000000000000000000000000000000100a"; // constant-product Pool and StablePool
const POOL_V3_FACTORY = "0x5d630126d908b46bcf8d00bc15e591a459375809"; // concentrated-liquidity PoolV3
const USDST = "0x937efa7e3a77e20bbdbd7c0d32b6514f368c1010";
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

// allPools(i) has no length getter, it returns the zero address past the end
const POOL_PAGE_SIZE = 20;
const MAX_POOLS = 200;

const BPS = 10_000n; // Pool swapFeeRate and lpSharePercent unit
const POOL_MAX_FEE_BPS = 1_000n; // Pool.setFeeParameters cap
const V3_FEE_UNIT = 1_000_000n; // PoolV3 fee() is in pips
const STABLE_FEE_UNIT = 10_000_000_000n; // StablePool FEE_DENOMINATOR
const STABLE_MAX_FEE = 5_000_000_000n; // StablePool MAX_FEE
const STABLE_ADMIN_FEE = 5_000_000_000n; // StablePool adminFee, half of each fee

const POOL_SWAP_EVENT = "event Swap(address sender, address tokenIn, address tokenOut, uint256 amountIn, uint256 amountOut)";
const STABLE_SWAP_EVENT = "event Swap(address indexed sender, address tokenIn, address tokenOut, uint256 amountIn, uint256 amountOut)";
const V3_SWAP_EVENT = "event Swap(address sender, address recipient, int256 amount0, int256 amount1, uint256 sqrtPriceX96, uint256 liquidity, int256 tick)";

const LABEL_FEES_TO_LPS = "Token Swap Fees To LPs";
const LABEL_FEES_TO_PROTOCOL = "Token Swap Fees To Protocol";

// a wallet whose swaps in a pool net to zero over the day made round trips
const ROUND_TRIP_MIN_SWAPS = 2;
const ROUND_TRIP_NET_PER_GROSS = 100n; // |net| <= 1% of gross

type Leg = { token: string; amount: bigint };
// protocolFee mirrors each contract's rounding
type Rate = { feeNumerator: bigint; feeDenominator: bigint; protocolFee: (fee: bigint) => bigint };
type V3Pool = { pool: string; token0: string; token1: string; fee: bigint };
// position: signed pool-side change of one fixed pool token
type Swap = { pool: string; sender: string; leg: Leg; rate: Rate; position: bigint };

async function getPools(api: ChainApi, factory: string): Promise<string[]> {
  const pools: string[] = [];
  for (let start = 0; start < MAX_POOLS; start += POOL_PAGE_SIZE) {
    const calls = Array.from({ length: POOL_PAGE_SIZE }, (_, i) => ({ params: [start + i] }));
    const page: string[] = (await api.multiCall({ target: factory, abi: "function allPools(uint256) view returns (address)", calls })).map((pool: string) => pool.toLowerCase());
    const end = page.indexOf(ZERO_ADDRESS);
    if (end === -1) { pools.push(...page); continue; }
    if (page.slice(end).some((pool) => pool !== ZERO_ADDRESS)) throw new Error(`${factory} allPools has a gap at index ${start + end}`);
    return pools.concat(page.slice(0, end));
  }
  throw new Error(`${factory} lists more than ${MAX_POOLS} pools`);
}

// isStable, tokens and fee tier are immutable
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
  return pools.map((pool, i) => {
    const fee = BigInt(fees[i]);
    if (fee <= 0n || fee >= V3_FEE_UNIT) throw new Error(`unexpected fee tier on ${pool}: ${fee}`);
    return { pool, token0: token0s[i].toLowerCase(), token1: token1s[i].toLowerCase(), fee };
  });
}

// Pool: LPs keep lpSharePercent of the fee, the rest goes to the FeeCollector
async function getPoolRates(api: ChainApi, pools: string[]): Promise<Record<string, Rate>> {
  if (!pools.length) return {};
  const defaultFeeBps = BigInt(await api.call({ target: POOL_FACTORY, abi: "uint256:swapFeeRate" }));
  const defaultLpShareBps = BigInt(await api.call({ target: POOL_FACTORY, abi: "uint256:lpSharePercent" }));
  const feeBps = await api.multiCall({ calls: pools, abi: "uint256:swapFeeRate" });
  const lpShareBps = await api.multiCall({ calls: pools, abi: "uint256:lpSharePercent" });
  return Object.fromEntries(pools.map((pool, i) => {
    // 0 means the pool uses the factory default
    const fee = BigInt(feeBps[i]) || defaultFeeBps;
    const lpShare = BigInt(lpShareBps[i]) || defaultLpShareBps;
    if (fee <= 0n || fee > POOL_MAX_FEE_BPS || lpShare <= 0n || lpShare > BPS) throw new Error(`unexpected fee parameters on ${pool}: ${fee} ${lpShare}`);
    return [pool, { feeNumerator: fee, feeDenominator: BPS, protocolFee: (swapFee: bigint) => swapFee - swapFee * lpShare / BPS }];
  }));
}

// StablePool: fee() is static while offpegFeeMultiplier <= FEE_DENOMINATOR
async function getStableRates(api: ChainApi, pools: string[]): Promise<Record<string, Rate>> {
  if (!pools.length) return {};
  const fees = await api.multiCall({ calls: pools, abi: "uint256:fee" });
  const offpegMultipliers = await api.multiCall({ calls: pools, abi: "uint256:offpegFeeMultiplier" });
  return Object.fromEntries(pools.map((pool, i) => {
    const fee = BigInt(fees[i]);
    if (fee > STABLE_MAX_FEE) throw new Error(`unexpected fee on ${pool}: ${fee}`);
    if (BigInt(offpegMultipliers[i]) > STABLE_FEE_UNIT) throw new Error(`${pool} charges a dynamic fee that its Swap event does not carry`);
    return [pool, { feeNumerator: fee, feeDenominator: STABLE_FEE_UNIT, protocolFee: (swapFee: bigint) => swapFee * STABLE_ADMIN_FEE / STABLE_FEE_UNIT }];
  }));
}

// PoolV3 feeProtocol packs 1/n protocol shares per direction, 0 = none
async function getFeeProtocols(api: ChainApi, pools: string[]): Promise<Record<string, bigint>> {
  if (!pools.length) return {};
  const feeProtocols = await api.multiCall({ calls: pools, abi: "uint256:feeProtocol" });
  return Object.fromEntries(pools.map((pool, i) => [pool, BigInt(feeProtocols[i])]));
}

// the USDST side when the pair has one, else the input side
function countedLeg(tokenIn: string, amountIn: bigint, tokenOut: string, amountOut: bigint): Leg {
  if (tokenIn === tokenOut || amountIn <= 0n || amountOut <= 0n) throw new Error(`invalid swap ${tokenIn} ${amountIn} -> ${tokenOut} ${amountOut}`);
  return tokenOut === USDST ? { token: tokenOut, amount: amountOut } : { token: tokenIn, amount: amountIn };
}

// Pool and StablePool: position in the lower-address token
function eventSwap(pool: string, log: any, rate: Rate): Swap {
  const tokenIn = log.tokenIn.toLowerCase();
  const tokenOut = log.tokenOut.toLowerCase();
  const amountIn = BigInt(log.amountIn);
  const amountOut = BigInt(log.amountOut);
  const position = tokenIn < tokenOut ? amountIn : -amountOut;
  return { pool, sender: log.sender.toLowerCase(), leg: countedLeg(tokenIn, amountIn, tokenOut, amountOut), rate, position };
}

// V3 amounts are pool-side signed, position in token0
function v3Swap(pool: V3Pool, log: any, feeProtocols: bigint): Swap {
  const amount0 = BigInt(log.amount0);
  const amount1 = BigInt(log.amount1);
  const zeroForOne = amount0 > 0n;
  if (zeroForOne === (amount1 > 0n)) throw new Error(`invalid swap on ${pool.pool}: ${amount0} ${amount1}`);
  const leg = zeroForOne ? countedLeg(pool.token0, amount0, pool.token1, -amount1) : countedLeg(pool.token1, amount1, pool.token0, -amount0);
  const feeProtocol = zeroForOne ? feeProtocols % 16n : feeProtocols >> 4n;
  const rate = { feeNumerator: pool.fee, feeDenominator: V3_FEE_UNIT, protocolFee: (swapFee: bigint) => feeProtocol === 0n ? 0n : swapFee / feeProtocol };
  return { pool: pool.pool, sender: log.sender.toLowerCase(), leg, rate, position: amount0 };
}

// contract senders (routers, zaps, the gas FeeRouter) trade for many users and are never matched
async function getRoundTrips(options: FetchOptions, swaps: Swap[]): Promise<Set<string>> {
  const groups = new Map<string, { sender: string; swaps: number; net: bigint; gross: bigint }>();
  for (const swap of swaps) {
    const key = `${swap.pool}|${swap.sender}`;
    const group = groups.get(key) ?? { sender: swap.sender, swaps: 0, net: 0n, gross: 0n };
    group.swaps++;
    group.net += swap.position;
    group.gross += swap.position < 0n ? -swap.position : swap.position;
    groups.set(key, group);
  }
  const toBlock = await options.getToBlock();
  const roundTrips = new Set<string>();
  for (const [key, group] of groups) {
    const net = group.net < 0n ? -group.net : group.net;
    if (group.swaps < ROUND_TRIP_MIN_SWAPS || net * ROUND_TRIP_NET_PER_GROSS > group.gross) continue;
    const code = await options.api.provider.getCode(group.sender, toBlock);
    if (typeof code !== "string") throw new Error(`no code answer for ${group.sender} at block ${toBlock}`);
    if (code === "0x") roundTrips.add(key);
  }
  return roundTrips;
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

  // allPools only appends, and STRATO historical eth_call can answer with latest state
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

  const roundTrips = await getRoundTrips(options, swaps);
  for (const { pool, sender, leg, rate } of swaps) {
    const fee = leg.amount * rate.feeNumerator / rate.feeDenominator;
    const protocolFee = rate.protocolFee(fee);
    // round trips still pay real fees
    if (!roundTrips.has(`${pool}|${sender}`)) dailyVolume.add(leg.token, leg.amount);
    dailyFees.add(leg.token, fee, METRIC.SWAP_FEES);
    dailySupplySideRevenue.add(leg.token, fee - protocolFee, LABEL_FEES_TO_LPS);
    if (protocolFee > 0n) dailyRevenue.add(leg.token, protocolFee, LABEL_FEES_TO_PROTOCOL);
  }

  return { dailyVolume, dailyFees, dailyUserFees: dailyFees.clone(), dailyRevenue, dailyProtocolRevenue: dailyRevenue.clone(), dailySupplySideRevenue };
};

const methodology = {
  Volume: "Value of swaps on the STRATO DEX constant-product, StablePool and concentrated-liquidity pools, counted once on the USDST side of the trade, or on the input side when the pair has no USDST. Round trips are excluded: a wallet's swaps in a pool whose net position over the day is zero (at least two swaps, net within 1% of gross). Their fees are still counted.",
  Fees: "Swap fees paid by traders: each pool's on-chain fee rate applied to the counted side of every swap (0.3% on constant-product pools, 0.05% or 0.3% on StablePools, the pool's 0.01% to 1% tier on concentrated-liquidity pools).",
  UserFees: "Swap fees paid by traders on every STRATO DEX swap.",
  Revenue: "The protocol's share of swap fees, sent to the STRATO FeeCollector treasury: 30% on constant-product pools and 50% on StablePools. Concentrated-liquidity pools pay all fees to LPs while their protocol fee switch is off.",
  ProtocolRevenue: "Share of swap fees sent to the STRATO FeeCollector treasury: 30% on constant-product pools and 50% on StablePools.",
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
    [LABEL_FEES_TO_PROTOCOL]: "Protocol share of swap fees, transferred to the FeeCollector treasury (0x100d).",
  },
  ProtocolRevenue: {
    [LABEL_FEES_TO_PROTOCOL]: "Protocol share of swap fees, transferred to the FeeCollector treasury (0x100d).",
  },
  SupplySideRevenue: {
    [LABEL_FEES_TO_LPS]: "Share of swap fees that stays in the pools for liquidity providers.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  // round trips are matched over the whole day
  pullHourly: false,
  fetch,
  chains: [CHAIN.STRATO],
  // coins prices USDST from 2026-05-26
  start: '2026-05-27',
  methodology,
  breakdownMethodology,
};

export default adapter;
