import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";

// Ether Share, a token launchpad on Robinhood Chain (https://ethershare.xyz). A launch opens one or more Uniswap v4 pools that
// share the factory's fee hook. Contracts, verified on Blockscout: https://github.com/jpretak/ether-share-contracts
const POOL_MANAGER = "0x8366a39cc670b4001a1121b8f6a443a643e40951"; // Uniswap v4 on Robinhood Chain
const HOOKS = [
  "0x41bF10238F14d0D244c3E520Ed8A7d2540e6a044",
  "0x0084866546D135CA66d13e6F29f672BfB53FE044",
  "0xb76187627aE46cbFFfA0Cd6C50e21e0DBa1EA044",
];
const FACTORIES = [
  "0xE792D6eA3D3b5a661864f68B32D6a39F1bcA4874",
  "0xc759F095eaE47507aade1CE316BDBfBd559F5cE2",
  "0x19a059686450612f5fb4c720C9684a689906066b",
];
const FIRST_BLOCK = 115097153; // the first factory's deployment

const POOL_REGISTERED =
  "event PoolRegistered(bytes32 indexed poolId, address indexed token, address quote, address escrow, address protocolRecipient, address creator, uint16 feeBips, uint16 platformFeeBips, uint16 creatorFeeBips, uint16 tariffStartBips, uint32 tariffHold, uint32 tariffDuration)";
const FEES_TAKEN =
  "event FeesTaken(bytes32 indexed poolId, bool isBuy, address currency, uint256 holderFee, uint256 platformFee, uint256 creatorFee, uint256 tariff)";
const LIQUIDITY_FEE_TAKEN = "event LiquidityFeeTaken(bytes32 indexed poolId, address currency, uint256 amount)";
const SWAP =
  "event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)";
// keccak256("Swap(bytes32,address,int128,int128,uint160,uint128,int24,uint24)"), to filter the PoolManager's swaps by pool
const SWAP_TOPIC = "0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f";
// the factories emit one of these per token launched
const LAUNCHED =
  "event Launched(uint256 indexed id, address indexed creator, address indexed token, address distributor, address quote, bytes32 poolId, tuple(address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) poolKey, string name, string symbol, string metadataURI, uint256 totalSupply, uint160 startSqrtPriceX96, int24 tickLower, int24 tickUpper, uint128 liquidity, uint256 positionTokenId, uint256[9] terms)";
// What each launch pays, unchanged since the first factory. A change needs a dated switch here.
const LAUNCH_FEE = 2n * 10n ** 15n; // 0.002 ETH

const LAUNCH_FEES = "Launch Fees";
const HOLDERS = "Swap Fees To Token Holders";
const CREATORS = "Swap Fees To Token Creators";
const LIQUIDITY = "Swap Fees To Locked Liquidity";
const PLATFORM = "Swap Fees To Protocol";
const LAUNCH_TO_PROTOCOL = "Launch Fees To Protocol";

const abs = (x: bigint) => (x < 0n ? -x : x);
const position = (log: any) => Number(log.logIndex ?? log.index);

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const registered = await options.getLogs({ targets: HOOKS, eventAbi: POOL_REGISTERED, fromBlock: FIRST_BLOCK, cacheInCloud: true });
  const pools: Record<string, { token: string; quote: string }> = {};
  for (const p of registered) pools[p.poolId.toLowerCase()] = { token: p.token.toLowerCase(), quote: p.quote.toLowerCase() };

  const fees = await options.getLogs({ targets: HOOKS, eventAbi: FEES_TAKEN, entireLog: true, parseLog: true });
  const liquidity = await options.getLogs({ targets: HOOKS, eventAbi: LIQUIDITY_FEE_TAKEN, entireLog: true, parseLog: true });

  // The hook takes its fee from a swap's output side, so on a buy it is paid in the launched token. Those tokens are mostly
  // unpriced, so each is valued in the pool's quote asset at the price of the swap that paid it.
  const inToken = [...fees, ...liquidity].some((log: any) => log.args.currency.toLowerCase() === pools[log.args.poolId.toLowerCase()].token);
  const swapsByTx: Record<string, any[]> = {};
  if (inToken) {
    const swaps = await options.getLogs({
      target: POOL_MANAGER,
      eventAbi: SWAP,
      topics: [SWAP_TOPIC, Object.keys(pools)] as any,
      entireLog: true,
      parseLog: true,
    });
    for (const s of swaps) (swapsByTx[s.transactionHash] ??= []).push(s);
  }

  // [asset, amount] to count for a slice of the fee described by `log`
  const valued = (log: any, amount: bigint): [string, bigint] => {
    const id = log.args.poolId.toLowerCase();
    const { token, quote } = pools[id];
    const currency = log.args.currency.toLowerCase();
    if (currency !== token) return [currency, amount];
    // the hook runs after the swap, so the swap is the closest one for this pool before the fee's own log
    const swap = (swapsByTx[log.transactionHash] ?? [])
      .filter((s) => s.args.id.toLowerCase() === id && position(s) < position(log))
      .sort((a, b) => position(b) - position(a))[0];
    if (!swap) throw new Error(`Ether Share: no swap found for a fee in ${log.transactionHash}`);
    const [tokenDelta, quoteDelta] = token < quote ? [swap.args.amount0, swap.args.amount1] : [swap.args.amount1, swap.args.amount0];
    return [quote, (amount * abs(BigInt(quoteDelta))) / abs(BigInt(tokenDelta))];
  };

  const add = (log: any, amount: bigint, destination: string, isRevenue = false) => {
    if (amount === 0n) return;
    const [asset, value] = valued(log, amount);
    dailyFees.add(asset, value, METRIC.SWAP_FEES);
    (isRevenue ? dailyRevenue : dailySupplySideRevenue).add(asset, value, destination);
  };

  for (const log of fees) {
    add(log, BigInt(log.args.holderFee), HOLDERS);
    add(log, BigInt(log.args.creatorFee), CREATORS);
    // the tariff is a temporary extra charge on buys just after a launch; it goes to the protocol with the platform fee
    add(log, BigInt(log.args.platformFee) + BigInt(log.args.tariff), PLATFORM, true);
  }
  for (const log of liquidity) add(log, BigInt(log.args.amount), LIQUIDITY);

  const launches = await options.getLogs({ targets: FACTORIES, eventAbi: LAUNCHED });
  if (launches.length) {
    const paid = BigInt(launches.length) * LAUNCH_FEE;
    dailyFees.addGasToken(paid, LAUNCH_FEES);
    dailyRevenue.addGasToken(paid, LAUNCH_TO_PROTOCOL);
  }

  return { dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue, dailySupplySideRevenue };
};

const methodology = {
  Fees: "Every fee the launchpad's Uniswap v4 hooks take on swaps (holder, creator, liquidity and platform fees and the early-buy tariff), plus the fee paid to launch a token. Fees paid in a launched token are valued at the price of the swap that paid them.",
  Revenue: "The platform fee, the early-buy tariff and launch fees.",
  ProtocolRevenue: "The platform fee, the early-buy tariff and launch fees.",
  SupplySideRevenue: "The share of swap fees paid to the launched token's holders and creator, and locked into its pool's liquidity.",
};

const protocolBreakdown = {
  [PLATFORM]: "The platform fee and the early-buy tariff.",
  [LAUNCH_TO_PROTOCOL]: "The fee paid to launch a token.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.SWAP_FEES]: "Fees the hook takes on swaps in launchpad pools.",
    [LAUNCH_FEES]: "The fee paid to launch a token.",
  },
  Revenue: protocolBreakdown,
  ProtocolRevenue: protocolBreakdown,
  SupplySideRevenue: {
    [HOLDERS]: "Paid to holders of the launched token.",
    [CREATORS]: "Paid to the launched token's creator.",
    [LIQUIDITY]: "Locked permanently into the launched token's pool.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ROBINHOOD],
  start: "2026-11-15",
  methodology,
  breakdownMethodology,
};

export default adapter;
