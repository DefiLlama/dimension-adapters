import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { getUniV3LogAdapter, UniGetRevenueRatioProps } from "../../helpers/uniswap";
import { httpGet, httpPost } from "../../utils/fetchURL";

// HELLO DEX: concentrated-liquidity pools on Ethereum, BNB Chain, Base and Supra. https://app.hellotrade.fun

// --- EVM chains ---

const poolCreatedEvent = "event PoolCreated(address indexed token0, address indexed token1, uint24 indexed fee, int24 tickSpacing, address pool)";
const swapEvent = "event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint128 protocolFeesToken0, uint128 protocolFeesToken1)";

const factories: Record<string, { factory: string; fromBlock: number }[]> = {
  [CHAIN.ETHEREUM]: [{ factory: "0x26AaA70d55fD0988Eb9528884c5cD90c95AE0FdF", fromBlock: 23123679 }],
  [CHAIN.BASE]: [{ factory: "0x044963D0eA07aCCf3c4349a72811a42ACc2369d1", fromBlock: 34067682 }],
  // two live factories with the same pool contracts
  [CHAIN.BSC]: [
    { factory: "0x0F9823775b670Bd123A6369DE2a6E8B30341FdAE", fromBlock: 59040304 },
    { factory: "0x10a572C329cff36Ac61319C0b2fDab17dd43520B", fromBlock: 140615419 },
  ],
};

// The protocol share is set per pool and can change, so it is read from each Swap log
const getRevenueRatio = ({ protocolFeeRatio }: UniGetRevenueRatioProps) => {
  if (protocolFeeRatio === undefined) throw new Error("hello-dex: protocol fee ratio missing");
  return { _revenueRatio: protocolFeeRatio, _protocolRevenueRatio: protocolFeeRatio };
};

const fetchEvm = async (options: FetchOptions) => {
  const toBlock = await options.getToBlock();
  const pools: string[] = [];
  for (const { factory, fromBlock } of factories[options.chain]) {
    if (fromBlock > toBlock) continue;
    const logs = await options.getLogs({ target: factory, eventAbi: poolCreatedEvent, fromBlock, cacheInCloud: true });
    pools.push(...logs.map((log: any) => log.pool));
  }
  return getUniV3LogAdapter({ pools, swapEvent, userFeesRatio: 1, protocolFeesInSwapEvent: true, getRevenueRatio })(options);
};

// --- Supra (Move) ---

const RPC = "https://rpc-mainnet.supra.com";
const SWAP_TYPE = "0x93cc6143f53b3bea6aa8a95691fc7af8a505e22a4c7929f2188c7d21ecb7bb64::pool::Swap";
const HELLO_POOL = SWAP_TYPE.replace("::Swap", "");
const SUPRA_FA = "0xa"; // the SUPRA coin's paired fungible asset
const PAGE = 100; // the most events /rpc/v3/events returns a page
const FIRST_BLOCK = 62163569; // the first pool on mainnet (2026-12-14), a floor for the block search

const blockTime = async (height: number): Promise<number> => {
  const block = await httpGet(`${RPC}/rpc/v1/block/height/${height}`);
  return Math.floor(Number(block.header.timestamp.microseconds_since_unix_epoch) / 1e6);
};

// The first block at or after `ts` (unix seconds): interpolation search, falling back to halving
const blockAt = async (ts: number, latest: { height: number; time: number }): Promise<number> => {
  if (ts > latest.time) return latest.height + 1;
  let lo = FIRST_BLOCK, loT = await blockTime(lo);
  if (ts <= loT) return lo;
  let hi = latest.height, hiT = latest.time; // invariant: time(lo) < ts <= time(hi)
  while (hi - lo > 1) {
    let mid = lo + Math.round(((ts - loT) / (hiT - loT)) * (hi - lo));
    if (mid <= lo || mid >= hi || hi - lo < 64) mid = Math.floor((lo + hi) / 2);
    const t = await blockTime(mid);
    if (t < ts) { lo = mid; loT = t; } else { hi = mid; hiT = t; }
  }
  return hi;
};

// Every Swap in blocks [from, to), oldest first
const getSwaps = async (from: number, to: number): Promise<any[]> => {
  const out: any[] = [];
  if (from >= to) return out;
  let cursor = "";
  while (true) {
    const url = `${RPC}/rpc/v3/events/${encodeURIComponent(SWAP_TYPE)}?limit=${PAGE}&start_height=${from}&end_height=${to}${cursor ? `&start=${cursor}` : ""}`;
    const res = await httpGet(url, undefined, { withMetadata: true });
    const list = res.data?.data ?? [];
    out.push(...list);
    const next = String(res.headers["x-supra-cursor"] ?? "");
    if (!list.length || !next || next === cursor) break;
    cursor = next;
  }
  return out;
};

const fetchSupra = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const head = await httpGet(`${RPC}/rpc/v3/block`);
  const latest = { height: Number(head.header.height), time: Math.floor(Number(head.header.timestamp.microseconds_since_unix_epoch) / 1e6) };
  const from = await blockAt(options.startTimestamp, latest);
  const to = await blockAt(options.endTimestamp, latest);

  const swaps = (await getSwaps(from, to)).map((e) => e.event.data);

  // a pool's two tokens never change, so the current state is enough
  const tokens: Record<string, string[]> = {};
  for (const pool of new Set<string>(swaps.map((s) => s.pool))) {
    const res = await httpPost(`${RPC}/rpc/v3/view`, { function: `${HELLO_POOL}::pool_info`, type_arguments: [], arguments: [pool] });
    tokens[pool] = [res.result[0].inner, res.result[1].inner];
  }

  const add = (balances: any, asset: string, amount: number, label?: string) => {
    if (asset === SUPRA_FA) balances.addCGToken("supra", amount / 1e8, label);
    else balances.add(asset, amount, label);
  };

  for (const s of swaps) {
    const [token0, token1] = tokens[s.pool];
    const [tokenIn, tokenOut] = s.zero_for_one ? [token0, token1] : [token1, token0];
    const amountIn = Number(s.amount_in);
    if (!amountIn) continue;
    // Priced on the SUPRA leg when there is one. The fee is charged on the token paid in, so on the other leg it is the same share.
    const [asset, amount] = tokenOut === SUPRA_FA ? [tokenOut, Number(s.amount_out)] : [tokenIn, amountIn];
    const fee = amount * Number(s.fee) / amountIn;
    const protocolFee = amount * Number(s.protocol_fee) / amountIn;
    add(dailyVolume, asset, amount);
    add(dailyFees, asset, fee, METRIC.SWAP_FEES);
    add(dailyRevenue, asset, protocolFee, "Protocol fees");
    add(dailySupplySideRevenue, asset, fee - protocolFee, "LP fees");
  }

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees.clone(1, "Trading fees"),
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  };
};

const methodology = {
  Volume: "Every swap through a HELLO DEX pool, from the pools' Swap events. A multi-hop route counts once per pool it passes through.",
  Fees: "The swap fee of each pool (0.01% to 2.5%, fixed when the pool is created).",
  UserFees: "Traders pay every swap fee.",
  Revenue: "The protocol share of each swap fee, set per pool (40% to 70%) and read from every Swap event. It goes to the HELLO treasury; on newer pools a Scout who brought the coin can earn 2.5 to 5 points of it.",
  ProtocolRevenue: "The protocol share of each swap fee.",
  SupplySideRevenue: "The rest of each swap fee, which goes to the pool's liquidity providers.",
};

const breakdownMethodology = {
  Fees: { [METRIC.SWAP_FEES]: "Swap fees paid by traders." },
  UserFees: { "Trading fees": "Swap fees paid by traders." },
  Revenue: { "Protocol fees": "The protocol share of swap fees." },
  ProtocolRevenue: { "Protocol fees": "The protocol share of swap fees." },
  SupplySideRevenue: { "LP fees": "The share of swap fees kept by liquidity providers." },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  adapter: {
    [CHAIN.ETHEREUM]: { fetch: fetchEvm, start: "2025-08-12" },
    [CHAIN.BASE]: { fetch: fetchEvm, start: "2025-08-11" },
    [CHAIN.BSC]: { fetch: fetchEvm, start: "2025-08-27" },
    [CHAIN.SUPRA]: { fetch: fetchSupra, start: "2026-12-14" },
  },
  methodology,
  breakdownMethodology,
};

export default adapter;
