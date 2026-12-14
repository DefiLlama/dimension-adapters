import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";

// contracts: https://github.com/jpretak/ether-share-contracts/tree/main/deployments (direct-launch-mainnet-*)
const POOL_MANAGER = "0x8366a39cc670b4001a1121b8f6a443a643e40951";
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
const FIRST_BLOCK = 115097153;

const POOL_REGISTERED =
  "event PoolRegistered(bytes32 indexed poolId, address indexed token, address quote, address escrow, address protocolRecipient, address creator, uint16 feeBips, uint16 platformFeeBips, uint16 creatorFeeBips, uint16 tariffStartBips, uint32 tariffHold, uint32 tariffDuration)";
const FEES_TAKEN =
  "event FeesTaken(bytes32 indexed poolId, bool isBuy, address currency, uint256 holderFee, uint256 platformFee, uint256 creatorFee, uint256 tariff)";
const LIQUIDITY_FEE_TAKEN = "event LiquidityFeeTaken(bytes32 indexed poolId, address currency, uint256 amount)";
const SWAP =
  "event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)";
const SWAP_TOPIC = "0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f";
const LAUNCHED =
  "event Launched(uint256 indexed id, address indexed creator, address indexed token, address distributor, address quote, bytes32 poolId, tuple(address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) poolKey, string name, string symbol, string metadataURI, uint256 totalSupply, uint160 startSqrtPriceX96, int24 tickLower, int24 tickUpper, uint128 liquidity, uint256 positionTokenId, uint256[9] terms)";
const SETTINGS =
  "function settings() view returns ((address protocolTreasury, uint256 platformFeeBps, uint256 launchFee, uint256 minStartMarketCap, uint256 maxStartMarketCap, uint256 minFeeBps, uint256 maxFeeBps, uint256 tariffStartBps, uint256 tariffDuration, uint256 tariffHold, uint256 minCreatorFeeBps, uint256 maxCreatorFeeBps, uint256 minSupply, uint256 maxSupply, uint256 minLiquidityFeeHalfBps, uint256 maxLiquidityFeeHalfBps))";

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

  const poolOf = (log: any) => log.args.poolId.toLowerCase();
  const paidInToken = (log: any) => log.args.currency.toLowerCase() === pools[poolOf(log)].token;
  const tokenFeePools = [...new Set([...fees, ...liquidity].filter(paidInToken).map(poolOf))];

  const swapsByTx: Record<string, any[]> = {};
  if (tokenFeePools.length) {
    const swaps = await options.getLogs({
      target: POOL_MANAGER,
      eventAbi: SWAP,
      topics: [SWAP_TOPIC, tokenFeePools] as any,
      entireLog: true,
      parseLog: true,
    });
    for (const s of swaps) (swapsByTx[s.transactionHash] ??= []).push(s);
  }

  // a fee taken in the launched token is valued in the quote asset at the price of the swap that paid it
  const valued = (log: any, amount: bigint): [string, bigint] => {
    if (!paidInToken(log)) return [log.args.currency.toLowerCase(), amount];
    const id = poolOf(log);
    const { token, quote } = pools[id];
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
    add(log, BigInt(log.args.platformFee) + BigInt(log.args.tariff), PLATFORM, true);
  }
  for (const log of liquidity) add(log, BigInt(log.args.amount), LIQUIDITY);

  const launches = await options.getLogs({ targets: FACTORIES, eventAbi: LAUNCHED, flatten: false });
  const launched = FACTORIES.map((factory, i) => ({ factory, count: launches[i].length })).filter((f) => f.count);
  const settings = await options.api.multiCall({ abi: SETTINGS, calls: launched.map((f) => f.factory) });
  launched.forEach(({ count }, i) => {
    const paid = BigInt(count) * BigInt(settings[i].launchFee);
    dailyFees.addGasToken(paid, LAUNCH_FEES);
    dailyRevenue.addGasToken(paid, LAUNCH_TO_PROTOCOL);
  });

  return { dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue.clone(), dailySupplySideRevenue };
};

const methodology = {
  Fees: "Taxes traders pay on every swap in launched tokens' Uniswap v4 pools: holder, creator and liquidity taxes chosen by the token's creator (together at most 10%), a 1% platform fee and, on buys in the first 3 minutes after launch, a tariff that starts at 99% and falls to 0. Plus the 0.002 ETH fee paid to launch a token.",
  Revenue: "The 1% platform fee, the early-buy tariff and launch fees, all paid to Ether Share.",
  ProtocolRevenue: "The 1% platform fee, the early-buy tariff and launch fees, all paid to Ether Share.",
  SupplySideRevenue: "The holder tax paid to the launched token's holders, the creator tax paid to its creator, and the liquidity tax locked permanently into its pool.",
};

const protocolBreakdown = {
  [PLATFORM]: "The 1% platform fee and the early-buy tariff.",
  [LAUNCH_TO_PROTOCOL]: "The fee paid to launch a token.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.SWAP_FEES]: "Holder, creator, liquidity and platform taxes and the early-buy tariff on swaps in launched tokens' pools.",
    [LAUNCH_FEES]: "The fee paid to launch a token.",
  },
  Revenue: protocolBreakdown,
  ProtocolRevenue: protocolBreakdown,
  SupplySideRevenue: {
    [HOLDERS]: "Holder tax paid to the launched token's holders.",
    [CREATORS]: "Creator tax paid to the launched token's creator.",
    [LIQUIDITY]: "Liquidity tax locked permanently into the launched token's pool.",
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
