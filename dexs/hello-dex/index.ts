import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import ADDRESSES from "../../helpers/coreAssets.json";
import { METRIC } from "../../helpers/metrics";
import { getSupraEvents } from "../../helpers/supra";
import { getUniV3LogAdapter, UniGetRevenueRatioProps } from "../../helpers/uniswap";
import { httpGet, httpPost } from "../../utils/fetchURL";

const chainConfig: Record<string, { start: string; factories: { factory: string; fromBlock: number }[] }> = {
  [CHAIN.ETHEREUM]: { start: "2025-08-12", factories: [{ factory: "0x26AaA70d55fD0988Eb9528884c5cD90c95AE0FdF", fromBlock: 23123679 }] },
  [CHAIN.BASE]: { start: "2025-08-11", factories: [{ factory: "0x044963D0eA07aCCf3c4349a72811a42ACc2369d1", fromBlock: 34067682 }] },
  [CHAIN.BSC]: {
    start: "2025-08-27",
    factories: [
      { factory: "0x0F9823775b670Bd123A6369DE2a6E8B30341FdAE", fromBlock: 59040304 },
      { factory: "0x10a572C329cff36Ac61319C0b2fDab17dd43520B", fromBlock: 140615419 },
    ],
  },
  [CHAIN.SUPRA]: { start: "2026-12-14", factories: [] },
};

const LABELS = {
  LP: "LP fees",
  PROTOCOL: "Protocol fees",
  USER: "Trading fees",
  SCOUT: "Swap fees to Scouts",
};

const poolCreatedEvent = "event PoolCreated(address indexed token0, address indexed token1, uint24 indexed fee, int24 tickSpacing, address pool)";
const swapEvent = "event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint128 protocolFeesToken0, uint128 protocolFeesToken1)";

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

const SUPRA_RPC = "https://rpc-mainnet.supra.com";
const SUPRA_PACKAGE = "0x93cc6143f53b3bea6aa8a95691fc7af8a505e22a4c7929f2188c7d21ecb7bb64";
const SUPRA_FUNGIBLE_ASSET = "0xa"; // SUPRA as a fungible asset, priced through its coin type

const assertSupraReached = async (timestamp: number) => {
  const { header } = await httpGet(`${SUPRA_RPC}/rpc/v3/block`);
  if (Number(header.timestamp.microseconds_since_unix_epoch) / 1e6 < timestamp)
    throw new Error("hello-dex: the Supra RPC has not reached the end of the window yet");
};

const supraView = async (name: string, argument: string): Promise<any[]> => {
  const { result } = await httpPost(`${SUPRA_RPC}/rpc/v3/view`, { function: `${SUPRA_PACKAGE}::${name}`, type_arguments: [], arguments: [argument] });
  return result;
};

// Share of the protocol fee paid to the pool's Scout, the referrer who brought the coin
const getScoutShare = async (pool: string): Promise<number> => {
  const [scout] = await supraView("fee_engine::pool_info", pool);
  const [scoutBps, , isActive] = await supraView("fee_engine::scout", scout);
  if (!isActive) return 0;
  const [lpBps, maxScoutBps] = await supraView("fee_engine::split_of", pool);
  return Math.min(Number(scoutBps), Number(maxScoutBps)) / (10000 - Number(lpBps));
};

const fetchSupra = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  await assertSupraReached(options.endTimestamp);
  const swaps = await getSupraEvents(options, `${SUPRA_PACKAGE}::pool::Swap`);

  const poolTokens: Record<string, string[]> = {};
  const scoutShares: Record<string, number> = {};
  for (const pool of new Set<string>(swaps.map((swap) => swap.pool))) {
    const [token0, token1] = await supraView("pool::pool_info", pool);
    poolTokens[pool] = [token0.inner, token1.inner];
    scoutShares[pool] = await getScoutShare(pool);
  }

  for (const swap of swaps) {
    const amountIn = Number(swap.amount_in);
    if (!amountIn) continue;
    const [token0, token1] = poolTokens[swap.pool];
    const [tokenIn, tokenOut] = swap.zero_for_one ? [token0, token1] : [token1, token0];
    const [token, amount] = tokenOut === SUPRA_FUNGIBLE_ASSET ? [tokenOut, Number(swap.amount_out)] : [tokenIn, amountIn];
    const asset = token === SUPRA_FUNGIBLE_ASSET ? ADDRESSES.supra.SUPRA : token;
    // fees are charged in the token paid in, so they are applied as a share of the amount valued
    const fee = amount * Number(swap.fee) / amountIn;
    const protocolFee = amount * Number(swap.protocol_fee) / amountIn;
    const scoutFee = protocolFee * scoutShares[swap.pool];

    dailyVolume.add(asset, amount);
    dailyFees.add(asset, fee, METRIC.SWAP_FEES);
    dailyRevenue.add(asset, protocolFee - scoutFee, LABELS.PROTOCOL);
    dailySupplySideRevenue.add(asset, fee - protocolFee, LABELS.LP);
    dailySupplySideRevenue.add(asset, scoutFee, LABELS.SCOUT);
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
  Fees: "The swap fee of each pool (0.01% to 2.5%, fixed when the pool is created). The buy/sell tax some launched coins carry on Supra is a token tax and is not counted.",
  UserFees: "Traders pay every swap fee.",
  Revenue: "The protocol share of each swap fee, set per pool (40% to 70%) and read from every Swap event, less what goes to Scouts on Supra.",
  ProtocolRevenue: "The same as revenue: it goes to the HELLO treasury.",
  SupplySideRevenue: "The rest of each swap fee, which goes to the pool's liquidity providers. On a Supra pool whose coin was brought by a Scout (a referrer), also the Scout's 2.5% to 5% of the swap fee, paid out of the protocol share.",
};

const breakdownMethodology = {
  Fees: { [METRIC.SWAP_FEES]: "Swap fees paid by traders." },
  UserFees: { [LABELS.USER]: "Swap fees paid by traders." },
  Revenue: { [LABELS.PROTOCOL]: "The protocol share of swap fees, less the Scouts' part." },
  ProtocolRevenue: { [LABELS.PROTOCOL]: "The protocol share of swap fees, less the Scouts' part." },
  SupplySideRevenue: {
    [LABELS.LP]: "The share of swap fees kept by liquidity providers.",
    [LABELS.SCOUT]: "The part of the protocol share paid to the Scout who referred the pool's coin (Supra).",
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
