import { PromisePool } from "@supercharge/promise-pool";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { getUniV3LogAdapter, UniGetRevenueRatioProps } from "../../helpers/uniswap";
import { httpGet, httpPost } from "../../utils/fetchURL";

// HELLO DEX: concentrated-liquidity pools on Ethereum, BNB Chain, Base and Supra. https://app.hellotrade.fun

const chainConfig: Record<string, { start: string; factories: { factory: string; fromBlock: number }[] }> = {
  [CHAIN.ETHEREUM]: { start: "2025-08-12", factories: [{ factory: "0x26AaA70d55fD0988Eb9528884c5cD90c95AE0FdF", fromBlock: 23123679 }] },
  [CHAIN.BASE]: { start: "2025-08-11", factories: [{ factory: "0x044963D0eA07aCCf3c4349a72811a42ACc2369d1", fromBlock: 34067682 }] },
  // two live factories with the same pool contracts
  [CHAIN.BSC]: {
    start: "2025-08-27",
    factories: [
      { factory: "0x0F9823775b670Bd123A6369DE2a6E8B30341FdAE", fromBlock: 59040304 },
      { factory: "0x10a572C329cff36Ac61319C0b2fDab17dd43520B", fromBlock: 140615419 },
    ],
  },
  [CHAIN.SUPRA]: { start: "2026-12-14", factories: [] }, // Move pools, read by fetchSupra
};

const LABELS = {
  LP: "LP fees",
  PROTOCOL: "Protocol fees",
  USER: "Trading fees",
  COIN_TAX: "Coin tax",
  TAX_CREATOR: "Coin tax to creators",
  TAX_STAKERS: "Coin tax to coin stakers",
  TAX_BURNED: "Coin tax burned",
};

// --- EVM chains ---

const poolCreatedEvent = "event PoolCreated(address indexed token0, address indexed token1, uint24 indexed fee, int24 tickSpacing, address pool)";
const swapEvent = "event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint128 protocolFeesToken0, uint128 protocolFeesToken1)";

// The protocol share is set per pool and can change, so it is read from each Swap log
const getRevenueRatio = ({ protocolFeeRatio }: UniGetRevenueRatioProps) => {
  if (protocolFeeRatio === undefined) throw new Error("hello-dex: protocol fee ratio missing");
  return { _revenueRatio: protocolFeeRatio, _protocolRevenueRatio: protocolFeeRatio };
};

const fetchEvm = async (options: FetchOptions) => {
  const toBlock = await options.getToBlock();
  const pools: string[] = [];
  for (const { factory, fromBlock } of chainConfig[options.chain].factories) {
    if (fromBlock > toBlock) continue;
    const logs = await options.getLogs({ target: factory, eventAbi: poolCreatedEvent, fromBlock, cacheInCloud: true });
    pools.push(...logs.map((log: any) => log.pool));
  }
  return getUniV3LogAdapter({ pools, swapEvent, userFeesRatio: 1, protocolFeesInSwapEvent: true, getRevenueRatio })(options);
};

// --- Supra (Move) ---

const RPC = "https://rpc-mainnet.supra.com";
const HELLO = "0x93cc6143f53b3bea6aa8a95691fc7af8a505e22a4c7929f2188c7d21ecb7bb64";
const SWAP_EVENT = `${HELLO}::pool::Swap`;
// Some launched coins carry a buy/sell tax (at most 5%) that the pool charges on top of its swap fee
const TAX_EVENT = `${HELLO}::tax::TaxCollected`;
const SUPRA_FA = "0xa"; // the SUPRA coin's paired fungible asset
const PAGE = 100; // the most events /rpc/v3/events returns a page
const FIRST_BLOCK = 62163569; // the first pool on mainnet (2026-12-14), a floor for the block search

const blockTime = async (height: number): Promise<number> => {
  const block = await httpGet(`${RPC}/rpc/v1/block/height/${height}`);
  return Math.floor(Number(block.header.timestamp.microseconds_since_unix_epoch) / 1e6);
};

// The first block at or after `ts` (unix seconds, not after the head): interpolation search, falling back to halving
const blockAt = async (ts: number, head: { height: number; time: number }): Promise<number> => {
  let lo = FIRST_BLOCK, loT = await blockTime(lo);
  if (ts <= loT) return lo;
  let hi = head.height, hiT = head.time; // invariant: time(lo) < ts <= time(hi)
  while (hi - lo > 1) {
    let mid = lo + Math.round(((ts - loT) / (hiT - loT)) * (hi - lo));
    if (mid <= lo || mid >= hi || hi - lo < 64) mid = Math.floor((lo + hi) / 2);
    const t = await blockTime(mid);
    if (t < ts) { lo = mid; loT = t; } else { hi = mid; hiT = t; }
  }
  return hi;
};

// Every event of `type` in blocks [from, to), oldest first. The feed ends with an empty page and no cursor.
const getEvents = async (type: string, from: number, to: number): Promise<any[]> => {
  const out: any[] = [];
  if (from >= to) return out;
  let cursor = "";
  while (true) {
    const url = `${RPC}/rpc/v3/events/${encodeURIComponent(type)}?limit=${PAGE}&start_height=${from}&end_height=${to}${cursor ? `&start=${cursor}` : ""}`;
    const res = await httpGet(url, undefined, { withMetadata: true });
    const list = res.data?.data;
    if (!Array.isArray(list)) throw new Error(`hello-dex: no event list from Supra for ${type}`);
    out.push(...list);
    const next = String(res.headers["x-supra-cursor"] ?? "");
    if (!list.length || !next) return out;
    if (next === cursor) throw new Error(`hello-dex: Supra event cursor stuck for ${type}`);
    cursor = next;
  }
};

const fetchSupra = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const { header } = await httpGet(`${RPC}/rpc/v3/block`);
  const head = { height: Number(header.height), time: Math.floor(Number(header.timestamp.microseconds_since_unix_epoch) / 1e6) };
  if (head.time < options.endTimestamp) throw new Error("hello-dex: the Supra RPC has not reached the end of the window yet");
  const from = await blockAt(options.startTimestamp, head);
  const to = await blockAt(options.endTimestamp, head);

  const swaps = await getEvents(SWAP_EVENT, from, to);
  const taxes = await getEvents(TAX_EVENT, from, to);

  // a pool's two tokens never change, so the current state is enough
  const tokens: Record<string, string[]> = {};
  const { errors } = await PromisePool.withConcurrency(5).for([...new Set<string>(swaps.map((e) => e.event.data.pool))])
    .process(async (pool) => {
      const res = await httpPost(`${RPC}/rpc/v3/view`, { function: `${HELLO}::pool::pool_info`, type_arguments: [], arguments: [pool] });
      tokens[pool] = [res.result[0].inner, res.result[1].inner];
    });
  if (errors.length) throw errors[0];

  const add = (balances: any, asset: string, amount: number, label?: string) => {
    if (asset === SUPRA_FA) balances.addCGToken("supra", amount / 1e8, label);
    else balances.add(asset, amount, label);
  };

  // what each swap traded, by transaction, pool and token, to value the coin tax taken in the same swap
  const traded: Record<string, Record<string, number>> = {};

  for (const e of swaps) {
    const s = e.event.data;
    const [token0, token1] = tokens[s.pool];
    const [tokenIn, tokenOut] = s.zero_for_one ? [token0, token1] : [token1, token0];
    const amountIn = Number(s.amount_in);
    if (!amountIn) continue;
    const legs = traded[`${e.transaction_hash}|${s.pool}`] ??= {};
    legs[tokenIn] = (legs[tokenIn] ?? 0) + amountIn;
    legs[tokenOut] = (legs[tokenOut] ?? 0) + Number(s.amount_out);
    // Priced on the SUPRA leg when there is one. The fee is charged on the token paid in, so on the other leg it is the same share.
    const [asset, amount] = tokenOut === SUPRA_FA ? [tokenOut, Number(s.amount_out)] : [tokenIn, amountIn];
    const fee = amount * Number(s.fee) / amountIn;
    const protocolFee = amount * Number(s.protocol_fee) / amountIn;
    add(dailyVolume, asset, amount);
    add(dailyFees, asset, fee, METRIC.SWAP_FEES);
    add(dailyRevenue, asset, protocolFee, LABELS.PROTOCOL);
    add(dailySupplySideRevenue, asset, fee - protocolFee, LABELS.LP);
  }

  // The tax is charged in the coin; it is valued in the pool's other token at the price of its swap. None of it goes to HELLO.
  for (const e of taxes) {
    const t = e.event.data;
    const legs = traded[`${e.transaction_hash}|${t.pool}`];
    const quote = tokens[t.pool]?.find((token) => token !== t.token);
    if (!quote || !legs?.[t.token]) throw new Error(`hello-dex: coin tax without a swap in ${e.transaction_hash}`);
    const value = (amount: string) => Number(amount) * legs[quote] / legs[t.token];
    add(dailyFees, quote, value(t.amount), LABELS.COIN_TAX);
    if (Number(t.to_creator)) add(dailySupplySideRevenue, quote, value(t.to_creator), LABELS.TAX_CREATOR);
    if (Number(t.to_holders)) add(dailySupplySideRevenue, quote, value(t.to_holders), LABELS.TAX_STAKERS);
    if (Number(t.burned)) add(dailySupplySideRevenue, quote, value(t.burned), LABELS.TAX_BURNED);
  }

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees.clone(1, LABELS.USER),
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  };
};

const fetch = (options: FetchOptions) => options.chain === CHAIN.SUPRA ? fetchSupra(options) : fetchEvm(options);

const methodology = {
  Volume: "Swaps through HELLO DEX pools, from the pools' Swap events. On Ethereum, BNB Chain and Base only pools holding at least $200 are counted, up to the 42 largest per chain; on Supra every pool is. A multi-hop route counts once per pool it passes through.",
  Fees: "The swap fee of each pool (0.01% to 2.5%, fixed when the pool is created). On Supra also the buy/sell tax some launched coins carry (at most 5%), which the pool charges on top.",
  UserFees: "Traders pay every swap fee and coin tax.",
  Revenue: "The protocol share of each swap fee, set per pool (40% to 70%) and read from every Swap event. It goes to the HELLO treasury; on newer pools a Scout who brought the coin can earn 2.5 to 5 points of it.",
  ProtocolRevenue: "The protocol share of each swap fee.",
  SupplySideRevenue: "The rest of each swap fee, which goes to the pool's liquidity providers, and the coin tax, which goes to the coin's creator and stakers or is burned.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.SWAP_FEES]: "Swap fees paid by traders.",
    [LABELS.COIN_TAX]: "Buy/sell tax of launched coins on Supra, charged by the pool.",
  },
  UserFees: { [LABELS.USER]: "Swap fees and coin tax paid by traders." },
  Revenue: { [LABELS.PROTOCOL]: "The protocol share of swap fees." },
  ProtocolRevenue: { [LABELS.PROTOCOL]: "The protocol share of swap fees." },
  SupplySideRevenue: {
    [LABELS.LP]: "The share of swap fees kept by liquidity providers.",
    [LABELS.TAX_CREATOR]: "The part of a coin's tax paid to its creator.",
    [LABELS.TAX_STAKERS]: "The part of a coin's tax paid to the people staking that coin.",
    [LABELS.TAX_BURNED]: "The part of a coin's tax burned in that coin.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  methodology,
  breakdownMethodology,
};

export default adapter;
