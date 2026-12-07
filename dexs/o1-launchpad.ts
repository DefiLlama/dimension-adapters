import { formatUnits, Interface } from "ethers";
import { FetchGetLogsOptions, FetchOptions, SimpleAdapter } from "../adapters/types";
import { chainConfig as feeChains, DEFAULT_MAX_BLOCK_RANGE, ZERO } from "../fees/o1-launchpad/config";
import { events, lower } from "../fees/o1-launchpad/events";
import { CHAIN } from "../helpers/chains";
import { getPhantomSwapKeys, phantomSwapKey } from "../helpers/uniswap";

const Swap = "event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)";
const SwapTopic = new Interface([Swap]).getEvent("Swap")!.topicHash;
const BurnTrade = "event Trade(bytes32 indexed poolId, address indexed executor, bool isBuy, address indexed quoteToken, uint256 grossQuoteAmount, uint256 launchTokenAmount, uint256 burnAmount, bytes32 comment)";
const ConvertToAssets = "function convertToAssets(uint256 shares) view returns (uint256)";

// The Base pre-atomic rehearsal has on-chain fee history but is excluded from public Launchpad activity.
const baseRehearsalFactory = "0xb9e5910043353717af54d8dd34b6ee57ffe49c35";

// The Launchpad hooks are installed on these chain-specific Uniswap v4 PoolManagers.
const poolManagers: Record<string, string> = {
  [CHAIN.BASE]: "0x498581ff718922c3f8e6a244956af099b2652b2b",
  [CHAIN.ROBINHOOD]: "0x8366a39cc670b4001a1121b8f6a443a643e40951",
  [CHAIN.BSC]: "0x28e2ea090877bf75740558f6bfb36a5ffee9e9df",
  [CHAIN.ARC]: "0x8366a39cc670b4001a1121b8f6a443a643e40951",
  [CHAIN.XLAYER]: "0x360e68faccca8ca495c1b759fd9eee466db9fb32",
  [CHAIN.MONAD]: "0x188d586ddcf52439676ca21a244753fa19f9ea8e",
  [CHAIN.ELYSIUM]: "0xe2e105d3f7209a9da11f83ccf3e7398a753823f1",
};

type Deployment = { factory: string; hook: string; firstBlock: number; burnsQuote?: boolean };

// Volume also covers the retired Tax v1 deployment, PADS, and the wstO launch factories.
// Deployment addresses and first blocks come from the o1 Launchpad contract registry.
const extraDeployments: Record<string, Deployment[]> = {
  [CHAIN.BASE]: [
    { factory: "0x29cad997f3cf1aa9ca51e12be29c09e3e00f119a", hook: "0x0f519cb7c904063914c9440cba55deebeb0e6acc", firstBlock: 51657963 },
    { factory: "0xac7bd3254d7182a32ae3ce7fcd0ab86c88fcd91f", hook: "0xaa4b4fabf41754e759338778e6031a156eea6acc", firstBlock: 52196234, burnsQuote: true },
    { factory: "0xff6ff1dfa6938707db8dd78d7e74999e8177126f", hook: "0xfe97d6f3f59ec48f2953c702e55e0ca199392acc", firstBlock: 52233994 },
  ],
  [CHAIN.ROBINHOOD]: [
    { factory: "0xac7bd3254d7182a32ae3ce7fcd0ab86c88fcd91f", hook: "0x96268d6832bf2c552bb30c5fd6ea92228d816acc", firstBlock: 81837838, burnsQuote: true },
    { factory: "0xff6ff1dfa6938707db8dd78d7e74999e8177126f", hook: "0xa72db329ad404afc85e07dfbf125be9f977f2acc", firstBlock: 83656230 },
  ],
};

// These are ERC-4626 shares of O in the respective chain's vault (staking.o1.exchange).
const wsto: Record<string, string> = {
  [CHAIN.BASE]: "0x80c6bae89b636c6ee96fe8f198c0d6926c2c91df",
  [CHAIN.ROBINHOOD]: "0xe92bd1c05e4e308792003c8205127a6fa662b4d4",
};

type ChainLog = {
  address: string;
  transactionHash: string;
  blockNumber: number;
  logIndex: number;
  args: Record<string, any>;
};

const fetch = async (options: FetchOptions) => {
  const chain = options.chain;
  const dailyVolume = options.createBalances();
  const fromBlock = await options.getFromBlock();
  const toBlock = await options.getToBlock();
  if (fromBlock === null || toBlock === null || !Number.isInteger(fromBlock) || !Number.isInteger(toBlock)
    || fromBlock <= 0 || toBlock < fromBlock - 1)
    throw new Error(`Invalid o1 Launchpad block interval on ${chain}`);
  if (fromBlock > toBlock) return { dailyVolume };

  const { suites, maxBlockRange = DEFAULT_MAX_BLOCK_RANGE } = feeChains[chain];
  const deployments: Deployment[] = [...suites, ...(extraDeployments[chain] ?? [])]
    .filter(({ factory, firstBlock }) => firstBlock <= toBlock && (chain !== CHAIN.BASE || factory !== baseRehearsalFactory));
  if (!deployments.length) return { dailyVolume };

  async function readLogs(
    eventAbi: string, targets: string[], first: number,
    { cacheInCloud = false, topics }: Pick<FetchGetLogsOptions, "cacheInCloud" | "topics"> = {},
  ): Promise<ChainLog[]> {
    if (targets.length === 0) return [];
    const logs = await options.getLogs({
      targets, eventAbi, fromBlock: first === toBlock ? first - 1 : first, toBlock,
      onlyArgs: false, entireLog: true, parseLog: true, cacheInCloud, topics, skipCache: !cacheInCloud,
      // The indexer expands topic alternatives into separate queries. RPC handles the filter in one request.
      skipIndexer: Boolean(topics),
      // Keep factory history in a single cached range per emitter. Apply the chain's
      // window-query limit to swaps and fees only, so cached history is read once.
      maxBlockRange: cacheInCloud ? undefined : maxBlockRange,
    });
    const unique = new Map<string, ChainLog>();
    for (const log of logs) {
      const blockNumber = Number(log.blockNumber ?? log.block_number);
      const logIndex = Number(log.logIndex ?? log.log_index ?? log.index);
      const hash = log.transactionHash ?? log.transaction_hash;
      const address = log.address ?? log.source;
      if (!Number.isInteger(blockNumber) || !Number.isInteger(logIndex) || !hash || !address || !log.args)
        throw new Error(`Missing on-chain position for o1 Launchpad event on ${chain}`);
      if (blockNumber < first || blockNumber > toBlock) continue;
      const transactionHash = lower(hash);
      unique.set(`${transactionHash}:${logIndex}`, { address: lower(address), transactionHash, blockNumber, logIndex, args: log.args });
    }
    return [...unique.values()];
  }

  // Factory Launched events identify the o1-owned curve and its quote token, including launches
  // earlier than this window and swaps in the launch transaction itself.
  const factories = new Map(deployments.map(deployment => [deployment.factory, deployment]));
  const launches = await readLogs(events.launch, [...factories.keys()], Math.min(...deployments.map(d => d.firstBlock)), { cacheInCloud: true });
  const pools = new Map(launches.map(({ address, args }) => [lower(args.poolId), {
    quote: lower(args.quote), tokenIsCurrency0: lower(args.token) < lower(args.quote), deployment: factories.get(address)!,
  }]));
  if (!pools.size) return { dailyVolume };

  // For small registries, filter on indexed pool IDs so unrelated PoolManager traffic does not
  // fill RPC responses. Larger registries use a single manager scan with local membership checks.
  // The SDK accepts topic alternatives, although FetchGetLogsOptions types only scalar topics.
  const topics = pools.size <= 256 ? [SwapTopic, [...pools.keys()]] as unknown as FetchGetLogsOptions["topics"] : undefined;
  const swaps = await readLogs(Swap, [poolManagers[chain]], fromBlock, { topics });
  const launchSwaps = swaps.filter(log => pools.has(lower(log.args.id)));
  // Liquidity is locked by the launch hook. Also exclude near-net-zero same-pool round trips.
  const phantom = getPhantomSwapKeys(launchSwaps, []);
  const volume = new Map<string, bigint>();
  const add = (quote: string, amount: bigint) => volume.set(quote, (volume.get(quote) ?? 0n) + amount);
  const buys = new Map<string, { swap: ChainLog; quote: string; deployment: Deployment }>();

  // Join each afterSwap fee event to the immediately preceding swap for its pool in the tx.
  // Sells already carry the gross quote output in Swap. Buys carry the quote input net of the hook fee.
  const buySwaps: ChainLog[] = [];
  const buyHooks = new Set<Deployment>();
  for (const swap of launchSwaps) {
    if (phantom.has(phantomSwapKey(swap))) continue;
    const pool = pools.get(lower(swap.args.id))!;
    const a0 = BigInt(swap.args.amount0);
    const a1 = BigInt(swap.args.amount1);
    const quoteDelta = pool.tokenIsCurrency0 ? a1 : a0;
    const tokenDelta = pool.tokenIsCurrency0 ? a0 : a1;
    if (quoteDelta > 0n && tokenDelta < 0n) add(pool.quote, quoteDelta);
    if (quoteDelta < 0n && tokenDelta > 0n) {
      add(pool.quote, -quoteDelta);
      buySwaps.push(swap);
      buyHooks.add(pool.deployment);
    }
  }

  const hookList = [...buyHooks];
  const hookFees = await readLogs(events.trade, hookList.filter(h => !h.burnsQuote).map(h => h.hook), fromBlock);
  const burns = await readLogs(BurnTrade, hookList.filter(h => h.burnsQuote).map(h => h.hook), fromBlock);
  const swapSet = new Set(buySwaps);
  // Include the intervening sell swaps when matching fees so a sell fee cannot attach to a buy.
  const timeline = [...launchSwaps, ...hookFees, ...burns]
    .sort((a, b) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex);
  for (const entry of timeline) {
    const { args, transactionHash } = entry;
    const id = lower(args.id ?? args.poolId);
    const key = `${transactionHash}:${id}`;
    if (args.id !== undefined) {
      const pool = pools.get(id)!;
      if (swapSet.has(entry)) buys.set(key, { swap: entry, quote: pool.quote, deployment: pool.deployment });
      else buys.delete(key);
      continue;
    }
    const buy = buys.get(key);
    if (!buy || entry.address !== buy.deployment.hook || lower(args.executor) !== lower(buy.swap.args.sender)) continue;
    buys.delete(key);
    const currency = args.feeCurrency ?? args.quoteToken;
    if (lower(currency) === buy.quote) add(buy.quote, BigInt(args.totalFee ?? args.burnAmount));
  }

  for (const [quote, amount] of volume) {
    if (quote === ZERO) dailyVolume.addGasToken(amount);
    else if (quote === wsto[chain]) {
      const assets = await options.api.call({ target: quote, abi: ConvertToAssets, params: [amount.toString()] });
      dailyVolume.addCGToken("o1-exchange", Number(formatUnits(assets, 18)));
    } else dailyVolume.add(quote, amount);
  }
  return { dailyVolume };
};

// First UTC days with public Launchpad volume in the historical replay.
const volumeStarts: Partial<Record<string, string>> = {
  [CHAIN.BASE]: "2026-07-08",
  [CHAIN.ROBINHOOD]: "2026-07-03",
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: Object.fromEntries(Object.entries(feeChains).map(([chain, { start }]) => [
    chain, { start: volumeStarts[chain] ?? start },
  ])),
  methodology: {
    Volume: "Gross quote-side volume of swaps on public o1 Launchpad curves, including quote fees paid by buyers and swaps on wstO curves, with wstO valued at its historical redemption rate into O.",
  },
};

export default adapter;
