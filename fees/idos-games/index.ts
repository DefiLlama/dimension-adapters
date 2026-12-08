import axios from "axios";
import { ChainApi } from "@defillama/sdk";
import ADDRESSES from "../../helpers/coreAssets.json";
import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { queryDuneSql } from "../../helpers/dune";

/**
 * iDos Games: a launchpad for game and app tokens.
 * Website: https://idosgames.com   X: https://x.com/iDosGamesEngine
 * Contract map for indexers: https://idosgames.com/docs/en/token/token-api/#for-indexers
 *
 * Every contract and config the platform runs is published in its versioned public registry. Network stacks of
 * release v4core-2026.12 and later are listed from registry version 4 on; a new network stack is a new version, so
 * the adapter reads version 4 and every later one until the registry answers null:
 *   EVM:    https://api.idosgames.com/api/StaticData/EvmChainConfigs/{version}  (keyed by chain id)
 *   Solana: https://api.idosgames.com/api/StaticData/SolanaConfig/{version}
 *
 * EVM (Base, Robinhood Chain, Elysium): a launched token trades in a Uniswap v4 pool whose hook (FeeHook, one per
 * creator tax rate, feeHooks in the registry) takes a fixed fee on every swap, always in the pool's quote currency,
 * and sends it to the FeeSplitter (FeeTaken event). Tokens launched on the bonding-curve module trade on CurvePool
 * first (Bought / Sold events, fee field), which notifies the same FeeSplitter. The FeeSplitter splits each token's
 * fees by the shares fixed at launch (FeeSplitter.launchOf / Registered event, FeeSplitter._split):
 *   platform = fee - fee * creatorNum / creatorDen
 *   creator part = fee * creatorNum / creatorDen, of which holdersBps go to the token's stakers (HolderStaking),
 *   rewardBps to the game's reward pool (RewardPool) and the rest to the creator.
 *
 * Solana: tokens launch on Meteora Dynamic Bonding Curve pools under the platform's DBC configs (poolTiers,
 * poolConfiguration and retiredPoolConfigurations in the registry). The DBC trading fee is split by the config's
 * creator_trading_fee_percentage between the creator (paid to the creator_hub program, which shares it with the
 * token's stakers) and the platform (the configs' fee claimer); Meteora keeps its protocol fee. After graduation the
 * platform and the creator own permanently locked DAMM v2 positions and their fees are counted when claimed.
 * Tokens launched through pump.fun are not counted: their fees and volume are pump.fun's.
 */

const REGISTRY = "https://api.idosgames.com/api/StaticData";
const FIRST_VERSION = 4;
const MAX_VERSIONS = 100; // loop guard for the registry walk

// Meteora program ids, as in helpers/queries/dbc-config.sql and fees/bags: https://docs.meteora.ag/developer-guide/home
const DBC_PROGRAM = "dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN"; // Dynamic Bonding Curve
const DAMM_V2_PROGRAM = "cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG"; // DAMM v2 (cp-amm)

const FEE_TAKEN = "event FeeTaken(bytes32 indexed poolId, address indexed token, address currency, uint256 amount)";
const SWAP =
  "event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)";
// keccak-256 of the SWAP signature above (topic0), used with the poolId as topic1
const SWAP_TOPIC = "0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f";
const CURVE_BOUGHT =
  "event Bought(address indexed token, address indexed trader, uint256 quoteIn, uint256 tokensOut, uint256 fee, uint256 reserveQuote, uint256 reserveTokens)";
const CURVE_SOLD =
  "event Sold(address indexed token, address indexed trader, uint256 tokensIn, uint256 quoteOut, uint256 fee, uint256 reserveQuote, uint256 reserveTokens)";
const LAUNCH_OF =
  "function launchOf(address token) view returns ((address creator, address quote, address hook, uint32 creatorNum, uint32 creatorDen, uint16 holdersBps, uint16 rewardBps))";

const BPS = 10_000n;

const LABEL = {
  SWAP_FEES: "Token Swap Fees",
  CURVE_FEES: "Bonding Curve Fees",
  METEORA_FEES: "Meteora Protocol Fees",
  POSITION_FEES: "Graduated Pool Position Fees",
  TO_PLATFORM: "Trading Fees To Platform",
  POSITION_TO_PLATFORM: "Graduated Pool Fees To Platform",
  TO_CREATORS: "Trading Fees To Creators",
  POSITION_TO_CREATORS: "Graduated Pool Fees To Creators",
  TO_STAKERS: "Trading Fees To Token Stakers",
  TO_GAME_POOLS: "Trading Fees To Game Reward Pools",
  TO_METEORA: "Trading Fees To Meteora",
};

const registryCache: Record<string, Promise<any[]>> = {};
function registryVersions(kind: "EvmChainConfigs" | "SolanaConfig"): Promise<any[]> {
  if (!registryCache[kind])
    registryCache[kind] = (async () => {
      const versions: any[] = [];
      for (let v = FIRST_VERSION; v < FIRST_VERSION + MAX_VERSIONS; v++) {
        // the registry answers 200 with a null body past its last version; any other failure throws
        const { data } = await axios.get(`${REGISTRY}/${kind}/${v}`);
        if (data === null || data === "" || (typeof data === "object" && !Object.keys(data).length)) break;
        if (typeof data !== "object") throw new Error(`idos-games: registry ${kind}/${v} is not JSON`);
        versions.push(data);
      }
      if (!versions.length) throw new Error(`idos-games: registry ${kind} has no version ${FIRST_VERSION}`);
      return versions;
    })().catch((e) => {
      // a failed walk is not cached: the next call asks the registry again
      delete registryCache[kind];
      throw e;
    });
  return registryCache[kind];
}

const low = (a: any) => String(a).toLowerCase();
const isAddress = (a: any) => typeof a === "string" && /^0x[0-9a-fA-F]{40}$/.test(a) && !/^0x0{40}$/.test(a);
const abs = (v: bigint) => (v < 0n ? -v : v);

// chainId: the network's key in the EVM registry. start: first Registered on the FeeSplitter: Base 2026-12-06 10:38 UTC
// (block 66815758), Robinhood Chain 2026-12-07 18:18 UTC (block 132456680); Elysium's stack of release v4core-2026.12
// went live the same day as Robinhood's. Solana: the first launch under the registry's DBC configs is not pinned down
// yet, so no start is given.
const chainConfig: Record<string, any> = {
  [CHAIN.SOLANA]: { fetch: (o: FetchOptions) => fetchSolana(o) },
  [CHAIN.BASE]: { fetch: (o: FetchOptions) => fetchEvm(o), start: "2026-12-06", chainId: "8453" },
  [CHAIN.ROBINHOOD]: { fetch: (o: FetchOptions) => fetchEvm(o), start: "2026-12-07", chainId: "4663" },
  [CHAIN.ELYSIUM]: { fetch: (o: FetchOptions) => fetchEvm(o), start: "2026-12-07", chainId: "99901" }, // Elysium by Kinetiq
};

type Launch = { quote: string; creatorNum: bigint; creatorDen: bigint; holdersBps: bigint; rewardBps: bigint };

async function fetchEvm(options: FetchOptions) {
  const { createBalances, getLogs } = options;
  const chainId = chainConfig[options.chain].chainId;
  const stacks = (await registryVersions("EvmChainConfigs")).map((v) => v[chainId]).filter(Boolean);

  const hookToSplitter = new Map<string, string>();
  const curveToSplitter = new Map<string, string>();
  const poolManagers = new Set<string>();
  for (const s of stacks) {
    if (!isAddress(s.feeSplitterContractAddress)) continue;
    const splitter = low(s.feeSplitterContractAddress);
    for (const hook of Object.values(s.feeHooks || {})) if (isAddress(hook)) hookToSplitter.set(low(hook), splitter);
    if (isAddress(s.curvePoolContractAddress)) curveToSplitter.set(low(s.curvePoolContractAddress), splitter);
    if (isAddress(s.v4PoolManagerAddress)) poolManagers.add(low(s.v4PoolManagerAddress));
  }
  if (poolManagers.size > 1) throw new Error(`idos-games: ${options.chain} lists more than one v4 PoolManager`);
  const [poolManager] = [...poolManagers];

  const logOptions = { entireLog: true, parseLog: true };
  const feeLogs: any[] = hookToSplitter.size ? await getLogs({ targets: [...hookToSplitter.keys()], eventAbi: FEE_TAKEN, ...logOptions }) : [];
  const curveTargets = [...curveToSplitter.keys()];
  const [boughtLogs, soldLogs]: any[][] = curveTargets.length
    ? [
        await getLogs({ targets: curveTargets, eventAbi: CURVE_BOUGHT, ...logOptions }),
        await getLogs({ targets: curveTargets, eventAbi: CURVE_SOLD, ...logOptions }),
      ]
    : [[], []];

  // the shares of every token that paid a fee in the window, from the FeeSplitter that holds them
  const splitterOf = new Map<string, string>();
  for (const l of feeLogs) splitterOf.set(low(l.args.token), hookToSplitter.get(low(l.address))!);
  for (const l of [...boughtLogs, ...soldLogs]) splitterOf.set(low(l.args.token), curveToSplitter.get(low(l.address))!);
  const tokens = [...splitterOf.keys()];
  // the shares are fixed at launch and never change, so they are read at the latest block: the public RPCs of some
  // networks (Robinhood Chain) keep no historical state
  const launchRows = await new ChainApi({ chain: options.chain }).multiCall({ abi: LAUNCH_OF, calls: tokens.map((t) => ({ target: splitterOf.get(t)!, params: [t] })) });
  const launches = new Map<string, Launch>();
  tokens.forEach((t, i) => {
    const r = launchRows[i];
    if (BigInt(r.creatorDen) === 0n) throw new Error(`idos-games: ${options.chain} token ${t} is not registered on ${splitterOf.get(t)}`);
    launches.set(t, {
      quote: low(r.quote),
      creatorNum: BigInt(r.creatorNum),
      creatorDen: BigInt(r.creatorDen),
      holdersBps: BigInt(r.holdersBps),
      rewardBps: BigInt(r.rewardBps),
    });
  });

  const dailyFees = createBalances();
  const dailyRevenue = createBalances();
  const dailySupplySideRevenue = createBalances();
  const dailyVolume = createBalances();
  // quote 0x0 is the network coin (ETH, HYPE)
  const add = (b: any, quote: string, amount: bigint, label?: string) =>
    /^0x0{40}$/.test(quote) ? b.addGasToken(amount.toString(), label) : b.add(quote, amount.toString(), label);

  // FeeSplitter._split, applied to the fee as it is taken
  const book = (token: string, currency: string, fee: bigint, label: string) => {
    const l = launches.get(token)!;
    if (currency !== l.quote) throw new Error(`idos-games: ${options.chain} fee of ${token} paid in ${currency}, its quote is ${l.quote}`);
    const creatorPart = (fee * l.creatorNum) / l.creatorDen;
    const toHolders = (creatorPart * l.holdersBps) / BPS;
    const toReward = (creatorPart * l.rewardBps) / BPS;
    add(dailyFees, l.quote, fee, label);
    add(dailyRevenue, l.quote, fee - creatorPart, LABEL.TO_PLATFORM);
    add(dailySupplySideRevenue, l.quote, creatorPart - toHolders - toReward, LABEL.TO_CREATORS);
    add(dailySupplySideRevenue, l.quote, toHolders, LABEL.TO_STAKERS);
    add(dailySupplySideRevenue, l.quote, toReward, LABEL.TO_GAME_POOLS);
  };

  const poolToken = new Map<string, string>();
  for (const l of feeLogs) {
    const token = low(l.args.token);
    poolToken.set(low(l.args.poolId), token);
    book(token, low(l.args.currency), BigInt(l.args.amount), LABEL.SWAP_FEES);
  }
  for (const l of boughtLogs) {
    const token = low(l.args.token);
    book(token, launches.get(token)!.quote, BigInt(l.args.fee), LABEL.CURVE_FEES);
    add(dailyVolume, launches.get(token)!.quote, BigInt(l.args.quoteIn));
  }
  for (const l of soldLogs) {
    const token = low(l.args.token);
    book(token, launches.get(token)!.quote, BigInt(l.args.fee), LABEL.CURVE_FEES);
    add(dailyVolume, launches.get(token)!.quote, BigInt(l.args.quoteOut) + BigInt(l.args.fee));
  }

  // pool volume: the quote side of every swap in the pools that paid a fee in the window; one call per pool,
  // a topic1 OR of many ids is slow on the v4 PoolManager
  if (poolToken.size && !poolManager) throw new Error(`idos-games: ${options.chain} has hook fees but no PoolManager in the registry`);
  for (const [poolId, token] of poolToken) {
    const quote = launches.get(token)!.quote;
    // v4 sorts the pool currencies; the network coin (0x0) is always currency0
    const tokenIs0 = token < quote;
    const swaps: any[] = await getLogs({ target: poolManager, eventAbi: SWAP, topics: [SWAP_TOPIC, poolId] });
    for (const s of swaps) add(dailyVolume, quote, abs(BigInt(tokenIs0 ? s.amount1 : s.amount0)));
  }

  return { dailyFees, dailyUserFees: dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue, dailySupplySideRevenue, dailyVolume };
}

const quoted = (list: string[]) => list.map((a) => `'${a.replace(/[^1-9A-HJ-NP-Za-km-z]/g, "")}'`).join(", ");

async function fetchSolana(options: FetchOptions) {
  const configs = new Set<string>();
  for (const c of await registryVersions("SolanaConfig")) {
    if (c.poolConfiguration) configs.add(c.poolConfiguration);
    for (const t of c.poolTiers || []) if (t?.poolConfiguration) configs.add(t.poolConfiguration);
    for (const r of c.retiredPoolConfigurations || []) if (r) configs.add(r);
  }
  if (!configs.size) throw new Error("idos-games: the Solana registry lists no DBC config");

  const { startTimestamp: start, endTimestamp: end } = options;
  // Dune partitions the decoded Solana tables by *_block_date: bound it next to every *_block_time
  const window = (column: string) => {
    const dateColumn = column.replace(/_block_time$/, "_block_date");
    return `${dateColumn} >= CAST(from_unixtime(${start}) AS DATE) AND ${dateColumn} <= CAST(from_unixtime(${end}) AS DATE)
      AND ${column} >= from_unixtime(${start}) AND ${column} < from_unixtime(${end})`;
  };
  const rows: { metric: string; quote_mint: string; amount: string }[] = await queryDuneSql(options, `
    WITH
      -- the platform's DBC configs, as listed in its registry, with the creator's share of the trading fee and the
      -- configs' fee claimer (the platform); a config created by either instruction version is found
      cfg_events AS (
        SELECT config, quote_mint, fee_claimer, config_parameters
        FROM meteora_solana.dynamic_bonding_curve_evt_evtcreateconfigv2
        WHERE evt_executing_account = '${DBC_PROGRAM}' AND config IN (${quoted([...configs])})
        UNION ALL
        SELECT account_config, account_quote_mint, account_fee_claimer, config_parameters
        FROM meteora_solana.dynamic_bonding_curve_call_create_config
        WHERE call_executing_account = '${DBC_PROGRAM}' AND account_config IN (${quoted([...configs])})
      ),
      cfg AS (
        SELECT config, MAX(quote_mint) AS quote_mint, MAX(fee_claimer) AS fee_claimer,
          MAX(CAST(COALESCE(JSON_EXTRACT_SCALAR(config_parameters, '$.ConfigParameters.collect_fee_mode'), JSON_EXTRACT_SCALAR(config_parameters, '$.collect_fee_mode')) AS INT)) AS collect_fee_mode,
          MAX(CAST(COALESCE(JSON_EXTRACT_SCALAR(config_parameters, '$.ConfigParameters.creator_trading_fee_percentage'), JSON_EXTRACT_SCALAR(config_parameters, '$.creator_trading_fee_percentage')) AS INT)) AS creator_fee_pct
        FROM cfg_events
        GROUP BY 1
      ),
      curve AS (
        SELECT c.quote_mint, COALESCE(c.creator_fee_pct, 0) AS creator_fee_pct,
          -- the quote side: what a buyer paid in, what a seller received (trade_direction 1 is a buy)
          CAST(JSON_EXTRACT_SCALAR(s.swap_result, CASE WHEN s.trade_direction = 1 THEN '$.SwapResult2.included_fee_input_amount' ELSE '$.SwapResult2.output_amount' END) AS DECIMAL(38,0)) AS volume,
          CAST(JSON_EXTRACT_SCALAR(s.swap_result, '$.SwapResult2.trading_fee') AS DECIMAL(38,0)) AS trading_fee,
          CAST(JSON_EXTRACT_SCALAR(s.swap_result, '$.SwapResult2.protocol_fee') AS DECIMAL(38,0)) AS protocol_fee,
          CAST(JSON_EXTRACT_SCALAR(s.swap_result, '$.SwapResult2.referral_fee') AS DECIMAL(38,0)) AS referral_fee,
          -- fees charged in the launched token (collect_fee_mode 1 on buys) are left out
          NOT (c.collect_fee_mode = 1 AND s.trade_direction = 1) AS fee_in_quote
        FROM meteora_solana.dynamic_bonding_curve_evt_evtswap2 s
        JOIN cfg c ON c.config = s.config
        WHERE s.evt_executing_account = '${DBC_PROGRAM}' AND ${window("s.evt_block_time")}
      ),
      -- graduated pools and their DBC creator; token B of a pool migrated from DBC is the quote mint
      graduated AS (
        SELECT DISTINCT m.account_pool AS pool, c.quote_mint, c.fee_claimer, p.creator
        FROM meteora_solana.dynamic_bonding_curve_call_migration_damm_v2 m
        JOIN cfg c ON c.config = m.account_config
        JOIN meteora_solana.dynamic_bonding_curve_evt_evtinitializepool p ON p.pool = m.account_virtual_pool AND p.config = m.account_config
      ),
      positions AS (
        SELECT g.quote_mint, e.owner = g.fee_claimer AS to_platform, CAST(e.fee_b_claimed AS DECIMAL(38,0)) AS fee
        FROM meteora_solana.cp_amm_evt_evtclaimpositionfee e
        JOIN graduated g ON g.pool = e.pool
        WHERE e.evt_executing_account = '${DAMM_V2_PROGRAM}' AND e.owner IN (g.fee_claimer, g.creator)
          AND ${window("e.evt_block_time")}
      )
    SELECT 'volume' AS metric, quote_mint, CAST(SUM(volume) AS VARCHAR) AS amount FROM curve GROUP BY 2
    UNION ALL SELECT 'trading_fee', quote_mint, CAST(SUM(trading_fee) AS VARCHAR) FROM curve WHERE fee_in_quote GROUP BY 2
    UNION ALL SELECT 'creator_fee', quote_mint, CAST(SUM(trading_fee * creator_fee_pct / 100) AS VARCHAR) FROM curve WHERE fee_in_quote GROUP BY 2
    UNION ALL SELECT 'meteora_fee', quote_mint, CAST(SUM(protocol_fee + referral_fee) AS VARCHAR) FROM curve WHERE fee_in_quote GROUP BY 2
    UNION ALL SELECT 'position_platform', quote_mint, CAST(SUM(fee) AS VARCHAR) FROM positions WHERE to_platform GROUP BY 2
    UNION ALL SELECT 'position_creator', quote_mint, CAST(SUM(fee) AS VARCHAR) FROM positions WHERE NOT to_platform GROUP BY 2
  `);

  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const dailyVolume = options.createBalances();
  // Dune sums come back as exact integer strings in the mint's base units
  const amount = (r: { amount: string }) => BigInt(String(r.amount ?? "0").split(".")[0] || "0");
  for (const r of rows) {
    const v = amount(r);
    const mint = r.quote_mint;
    switch (r.metric) {
      case "volume":
        dailyVolume.add(mint, v.toString());
        break;
      case "trading_fee":
        dailyFees.add(mint, v.toString(), LABEL.CURVE_FEES);
        dailyRevenue.add(mint, v.toString(), LABEL.TO_PLATFORM);
        break;
      case "creator_fee":
        // the creator's share is paid out of the trading fee booked to the platform above
        dailyRevenue.subtractToken(mint, v.toString(), LABEL.TO_PLATFORM);
        dailySupplySideRevenue.add(mint, v.toString(), LABEL.TO_CREATORS);
        break;
      case "meteora_fee":
        dailyFees.add(mint, v.toString(), LABEL.METEORA_FEES);
        dailySupplySideRevenue.add(mint, v.toString(), LABEL.TO_METEORA);
        break;
      case "position_platform":
        dailyFees.add(mint, v.toString(), LABEL.POSITION_FEES);
        dailyRevenue.add(mint, v.toString(), LABEL.POSITION_TO_PLATFORM);
        break;
      case "position_creator":
        dailyFees.add(mint, v.toString(), LABEL.POSITION_FEES);
        dailySupplySideRevenue.add(mint, v.toString(), LABEL.POSITION_TO_CREATORS);
        break;
      default:
        throw new Error(`idos-games: unknown Dune metric ${r.metric}`);
    }
  }
  return { dailyFees, dailyUserFees: dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue, dailySupplySideRevenue, dailyVolume };
}

const methodology = {
  Fees: "EVM: the fixed fee the launchpad's Uniswap v4 hooks take on every swap of a launched token (FeeTaken), plus bonding-curve trading fees (CurvePool Bought/Sold). Solana: Meteora DBC trading fees on pools under the platform's configs, including Meteora's protocol and referral fees, plus the fees of the platform's and creators' locked DAMM v2 positions in graduated pools, when claimed.",
  Revenue: "The platform's share: on EVM the part of each fee the FeeSplitter keeps for the platform (fee minus the creator part fixed at launch), on Solana the trading fee minus the creator's configured share, plus the platform's DAMM v2 position fees.",
  ProtocolRevenue: "All revenue goes to the platform.",
  SupplySideRevenue: "Creators' income, the part of it paid to the launched token's stakers and to the game's reward pool, creators' DAMM v2 position fees, and Meteora's protocol and referral fees.",
  Volume: "The quote side of every swap in the launched tokens' Uniswap v4 pools and bonding curves (EVM) and of every Meteora DBC bonding-curve swap (Solana). Counted under Uniswap v4 and Meteora as well.",
};

const breakdownMethodology = {
  Fees: {
    [LABEL.SWAP_FEES]: "The hook's fee on every swap in a launched token's Uniswap v4 pool: 1% for the platform plus the creator tax chosen at launch, taken in the pool's quote currency.",
    [LABEL.CURVE_FEES]: "Bonding-curve trading fees: CurvePool on EVM, the DBC trading fee on Solana.",
    [LABEL.METEORA_FEES]: "Meteora's protocol fee and the referral fee on Solana DBC swaps.",
    [LABEL.POSITION_FEES]: "Fees of the platform's and the creator's permanently locked DAMM v2 positions in graduated Solana pools, when claimed.",
  },
  Revenue: {
    [LABEL.TO_PLATFORM]: "The platform's share of trading fees.",
    [LABEL.POSITION_TO_PLATFORM]: "Fees of the platform's locked DAMM v2 positions in graduated Solana pools.",
  },
  ProtocolRevenue: {
    [LABEL.TO_PLATFORM]: "The platform's share of trading fees.",
    [LABEL.POSITION_TO_PLATFORM]: "Fees of the platform's locked DAMM v2 positions in graduated Solana pools.",
  },
  SupplySideRevenue: {
    [LABEL.TO_CREATORS]: "The token creator's share of trading fees.",
    [LABEL.TO_STAKERS]: "The part of the creator's share the creator gave to the token's stakers at launch (EVM HolderStaking).",
    [LABEL.TO_GAME_POOLS]: "The part of the creator's share the creator gave to the game's player reward pool at launch (EVM RewardPool).",
    [LABEL.POSITION_TO_CREATORS]: "Fees of the creator's locked DAMM v2 positions in graduated Solana pools.",
    [LABEL.TO_METEORA]: "Meteora's protocol fee and the referral fee on Solana DBC swaps.",
  },
};

const adapter: SimpleAdapter = {
  version: 1, // the Solana leg is a Dune query, which must run daily
  dependencies: [Dependencies.DUNE],
  isExpensiveAdapter: true,
  adapter: chainConfig,
  methodology,
  breakdownMethodology,
  doublecounted: true, // the pools are Uniswap v4 and Meteora pools, whose listings count the same volume and LP fees
};

export default adapter;
