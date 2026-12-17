import { BaseAdapter, Dependencies, FetchOptions, FetchResultV2, FetchV2, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { getUniV2LogAdapter } from "../helpers/uniswap";
import * as sdk from "@defillama/sdk";
import { queryAllium } from "../helpers/allium";
import { queryClickhouse } from "../helpers/indexer";
import { getDefaultDexTokensWhitelisted, getDexTokensBlacklisted } from "../helpers/lists";
import { Row } from "../helpers/indexer";
import ADDRESSES from "../helpers/coreAssets.json";
import { isCoreAsset } from "../helpers/prices";

const METRIC = {
  SWAP_FEES: 'Token Swap Fees',
  PROTOCOL_REVENUE: 'Swap Fees To Protocol',
  HOLDERS_REVENUE: 'Swap Fees To Holders',
  LP_REVENUE: 'Swap Fees To Liquidity Providers',
  BUY_BACK_AND_BURN: 'Buy Back And Burn CAKE',
}

// --- Fee config (shared V2 rates) ---

const FEE_CONFIG = {
  type: "volume" as const,
  Fees: 0.25,
  ProtocolRevenue: 0.0225,
  HoldersRevenue: 0.0575,
  UserFees: 0.25,
  SupplySideRevenue: 0.17,
  Revenue: 0.08
};

const CAKE_BURN_RATE_CHANGE_TIMESTAMP = 1655380606;
const FEE_CONFIG_BEFORE_BURN_RATE_CHANGE = { ...FEE_CONFIG, ProtocolRevenue: 0.03, HoldersRevenue: 0.05 };

// --- Data source types ---

enum DataSource {
  LOGS = 'logs',
  CUSTOM = 'custom',
}

interface BaseChainConfig {
  start: string;
  dataSource: DataSource;
}

interface LogsChainConfig extends BaseChainConfig {
  dataSource: DataSource.LOGS;
  factory: string;
}

interface CustomChainConfig extends BaseChainConfig {
  dataSource: DataSource.CUSTOM;
}

type ChainConfig = LogsChainConfig | CustomChainConfig;

// --- Protocol config for V2 ---

const PANCAKE_V2_BSC_FACTORY = '0xca143ce32fe78f1f7019d7d551a6402fc5350c73';
const PROTOCOL_CONFIG: Record<string, ChainConfig> = {
  [CHAIN.BSC]: {
    start: '2021-04-23',
    dataSource: DataSource.CUSTOM,
  },
  [CHAIN.ETHEREUM]: {
    start: '2022-09-27',
    dataSource: DataSource.LOGS,
    factory: '0x1097053fd2ea711dad45caccc45eff7548fcb362',
  },
  [CHAIN.POLYGON_ZKEVM]: {
    start: '2023-06-28',
    dataSource: DataSource.LOGS,
    factory: '0x02a84c1b3BBD7401a5f7fa98a384EBC70bB5749E'
  },
  [CHAIN.ERA]: {
    start: '2023-07-24',
    dataSource: DataSource.LOGS,
    factory: '0xd03D8D566183F0086d8D09A84E1e30b58Dd5619d'
  },
  [CHAIN.ARBITRUM]: {
    start: '2023-08-08',
    dataSource: DataSource.LOGS,
    factory: '0x02a84c1b3bbd7401a5f7fa98a384ebc70bb5749e',
  },
  [CHAIN.LINEA]: {
    start: '2023-08-24',
    dataSource: DataSource.LOGS,
    factory: '0x02a84c1b3bbd7401a5f7fa98a384ebc70bb5749e',
  },
  [CHAIN.BASE]: {
    start: '2023-08-31',
    dataSource: DataSource.LOGS,
    factory: '0x02a84c1b3bbd7401a5f7fa98a384ebc70bb5749e',
  },
  [CHAIN.OP_BNB]: {
    start: '2023-09-19',
    dataSource: DataSource.LOGS,
    factory: '0x02a84c1b3BBD7401a5f7fa98a384EBC70bB5749E'
  },
  [CHAIN.APTOS]: {
    start: '2023-11-09',
    dataSource: DataSource.CUSTOM
  },
  [CHAIN.MONAD]: {
    start: '2025-11-23',
    dataSource: DataSource.LOGS,
    factory: '0x02a84c1b3BBD7401a5f7fa98a384EBC70bB5749E'
  },
  [CHAIN.ROBINHOOD]: {
    start: '2026-06-30',
    dataSource: DataSource.LOGS,
    factory: '0x02a84c1b3BBD7401a5f7fa98a384EBC70bB5749E'
  },
};

// --- ABIs ---

const ABIS = {
  POOL_CREATE: 'event PairCreated(address indexed token0, address indexed token1, address pair, uint256)',
  SWAP_EVENT: 'event Swap(address indexed sender, uint256 amount0In, uint256 amount1In, uint256 amount0Out, uint256 amount1Out, address indexed to)'
};

// --- BSC V2 data via indexer v2 (ClickHouse) ---

// keccak256("PairCreated(address,address,address,uint256)")
const PAIR_CREATED_TOPIC0 = '0x0d3648bd0f6ba80134a33ba9275ac585d9d315f0ad8355cddefde31afa28d0e9';
const PAIR_CREATED_SHORT_TOPIC0 = '0x0d3648bd';

// keccak256("Swap(address,uint256,uint256,uint256,uint256,address)")
const SWAP_TOPIC0 = '0xd78ad95fa46c994b6551d0da85fc275fe613ce37657fb8d5e3d130840159d822';
const SWAP_SHORT_TOPIC0 = '0xd78ad95f';

const shortAddrOf = (addr: string) => addr.substring(0, 10).toLowerCase();
const padTokenTo32Bytes = (addr: string) => '0x000000000000000000000000' + addr.replace(/^0x/, '').toLowerCase();

// Inline-quote a hex value (`0x` + N hex chars). Enforces an exact length so
// nothing unexpected lands in the SQL body, even though everything we pass in
// is already produced from chain data or our own padding helpers.
const hexLiteral = (s: string, expectedHexChars: number): string => {
  if (!new RegExp(`^0x[0-9a-f]{${expectedHexChars}}$`).test(s)) {
    throw new Error(`Invalid hex literal (expected 0x + ${expectedHexChars} hex chars): ${s}`);
  }
  return `'${s}'`;
};
const hexListSql = (arr: string[], expectedHexChars: number): string =>
  arr.map(x => hexLiteral(x.toLowerCase(), expectedHexChars)).join(', ');

// Find pairs where both token0 and token1 are in the whitelist. Returns the
// pair address and indexed (32-byte-padded) token0/token1 from PairCreated.
// PREWHERE: every filter touches only ZSTD(1)-or-uncompressed columns
// (chain, short_address, short_topic0, address, topic0, topic1, topic2), so
// the ZSTD(9)-compressed `data` column is read only for matching rows when
// SELECT pulls the pair address out of it.
//
// Address lists are inlined as literals (not Array(String) query params)
// because the SQL client serializes Array params into a single HTTP query
// parameter which Poco caps at ~64KB; a few thousand entries blow past that. The
// whitelist (~2K+ tokens on BSC) is wrapped in a WITH clause so it materializes
// once for both topic1/topic2 IN-checks. The 256KB max_query_size default is
// lifted at the call site (via clickhouse_settings HTTP param), NOT via an
// in-SQL SETTINGS clause — that one is parsed only AFTER the size check, so
// it can't raise its own ceiling.
const buildDiscoverPairsSql = (chainId: number, factory: string, paddedTokens: string[]): string => `
  WITH [${hexListSql(paddedTokens, 64)}] AS whitelist
  SELECT
    topic1 AS token0_padded,
    topic2 AS token1_padded,
    concat('0x', substring(data, 27, 40)) AS pair
  FROM evm_indexer.logs
  PREWHERE chain = ${chainId}
    AND short_address = '${shortAddrOf(factory)}'
    AND short_topic0 = '${PAIR_CREATED_SHORT_TOPIC0}'
    AND address = '${factory}'
    AND topic0 = '${PAIR_CREATED_TOPIC0}'
    AND has(whitelist, topic1)
    AND has(whitelist, topic2)
`;

// Aggregate Swap event amounts per pair. The data field is "0x" + four uint256
// (amount0In, amount1In, amount0Out, amount1Out) occupying 1-indexed hex chars
// 3..66, 67..130, 131..194 and 195..258. EVM packs uint256 big-endian, so
// reverse the bytes before reinterpretAsUInt256 (which reads little-endian).
//
// Group by (address, transaction_hash) first to flag same-transaction round
// trips through a single pair (same 1% rule as getPhantomSwapKeys in
// helpers/uniswap.ts): flagged groups are excluded from volume and returned
// separately so fees book only the net tokens retained by the pool.
//
// PREWHERE matches the `logs_fast_lookup` projection layout
// (chain, short_address, short_topic0, ...) so the engine prunes granules
// before touching the heavy `data` column. Address lists are inlined to
// dodge the Poco HTTP form-field size cap (see note above). The pair-address
// list can run ~5K entries (~220KB), so the caller bumps max_query_size via
// the HTTP clickhouse_settings channel (an in-SQL SETTINGS clause is parsed
// too late to help).
const buildSwapAggSql = (
  chainId: number,
  shortAddresses: string[],
  addresses: string[],
  fromBlock: number,
  toBlock: number,
): string => `
  WITH tx_swaps AS (
    SELECT
      address AS pair,
      transaction_hash,
      COUNT(*) AS swap_count,
      SUM(reinterpretAsUInt256(reverse(unhex(substring(data, 3, 64))))) AS a0_in,
      SUM(reinterpretAsUInt256(reverse(unhex(substring(data, 67, 64))))) AS a1_in,
      SUM(reinterpretAsUInt256(reverse(unhex(substring(data, 131, 64))))) AS a0_out,
      SUM(reinterpretAsUInt256(reverse(unhex(substring(data, 195, 64))))) AS a1_out
    FROM evm_indexer.logs
    PREWHERE chain = ${chainId}
      AND short_address IN (${hexListSql(shortAddresses, 8)})
      AND short_topic0 = '${SWAP_SHORT_TOPIC0}'
      AND address IN (${hexListSql(addresses, 40)})
      AND topic0 = '${SWAP_TOPIC0}'
      AND block_number >= ${fromBlock}
      AND block_number <= ${toBlock}
    GROUP BY address, transaction_hash
  )
  SELECT
    pair,
    toString(SUM(if(is_rt, toUInt256(0), a0_out))) AS amount0_out,
    toString(SUM(if(is_rt, toUInt256(0), a1_out))) AS amount1_out,
    toString(SUM(if(is_rt, a0_in, toUInt256(0)))) AS rt_amount0_in,
    toString(SUM(if(is_rt, a1_in, toUInt256(0)))) AS rt_amount1_in,
    toString(SUM(if(is_rt, a0_out, toUInt256(0)))) AS rt_amount0_out,
    toString(SUM(if(is_rt, a1_out, toUInt256(0)))) AS rt_amount1_out
  FROM (
    SELECT
      pair,
      a0_in,
      a1_in,
      a0_out,
      a1_out,
      (
        swap_count >= 2
        AND a0_in > 0 AND a0_out > 0 AND a1_in > 0 AND a1_out > 0
        AND abs(toFloat64(a0_in) - toFloat64(a0_out)) * 100 <= toFloat64(a0_in) + toFloat64(a0_out)
        AND abs(toFloat64(a1_in) - toFloat64(a1_out)) * 100 <= toFloat64(a1_in) + toFloat64(a1_out)
      ) AS is_rt
    FROM tx_swaps
  )
  GROUP BY pair
`;

type PairRow = Row & { pair: string; token0_padded: string; token1_padded: string };
type SwapAggRow = Row & {
  pair: string;
  amount0_out: string;
  amount1_out: string;
  rt_amount0_in: string;
  rt_amount1_in: string;
  rt_amount0_out: string;
  rt_amount1_out: string;
};

const unpadTopic = (t: string) => '0x' + String(t).slice(-40).toLowerCase();

const BSC_STABLECOIN_CG_IDS: Record<string, string> = {
  [ADDRESSES.bsc.USDT]: 'tether',
  [ADDRESSES.bsc.BUSD]: 'binance-usd',
  [ADDRESSES.bsc.USDC]: 'usd-coin',
};

const addBscVolume = (balances: sdk.Balances, token: string, amount: string) => {
  const cgId = BSC_STABLECOIN_CG_IDS[token];
  if (cgId) balances.addCGToken(cgId, Number(BigInt(amount) / BigInt(1e12)) / 1e6);
  else balances.add(token, amount);
};

type RoundTripPair = {
  token0: string;
  token1: string;
  in0: string;
  in1: string;
  out0: string;
  out1: string;
};

const priceKeyFor = (chain: string, token: string) =>
  chain === CHAIN.BSC && BSC_STABLECOIN_CG_IDS[token]
    ? `coingecko:${BSC_STABLECOIN_CG_IDS[token]}`
    : `${chain}:${token}`;

const tokenPriceFor = (
  chain: string,
  token: string,
  prices: Record<string, { price: number; decimals?: number }>,
): { price: number; decimals: number } | undefined => {
  const entry = prices[priceKeyFor(chain, token)];
  if (!entry || !(entry.price > 0)) return undefined;
  const decimals = chain === CHAIN.BSC && BSC_STABLECOIN_CG_IDS[token] ? 18 : entry.decimals;
  if (decimals === undefined) return undefined;
  return { price: entry.price, decimals };
};

async function addRoundTripRetainedFees(
  options: FetchOptions,
  result: ReturnType<typeof calculateFeesBalances>,
  rtPairs: RoundTripPair[],
) {
  if (!rtPairs.length) return;
  const keys = Array.from(
    new Set(rtPairs.flatMap(({ token0, token1 }) => [priceKeyFor(options.chain, token0), priceKeyFor(options.chain, token1)])),
  );
  const prices = await sdk.coins.getPrices(keys, options.toTimestamp);
  let rtRetainedUsd = 0;
  for (const { token0, token1, in0, in1, out0, out1 } of rtPairs) {
    const p0 = tokenPriceFor(options.chain, token0, prices);
    const p1 = tokenPriceFor(options.chain, token1, prices);
    if (!p0 || !p1) continue;
    const net0Usd = (Number(BigInt(in0) - BigInt(out0)) / 10 ** p0.decimals) * p0.price;
    const net1Usd = (Number(BigInt(in1) - BigInt(out1)) / 10 ** p1.decimals) * p1.price;
    const rtOutUsd =
      (Number(BigInt(out0)) / 10 ** p0.decimals) * p0.price +
      (Number(BigInt(out1)) / 10 ** p1.decimals) * p1.price;
    rtRetainedUsd += Math.max(0, Math.min(net0Usd + net1Usd, rtOutUsd * (FEE_CONFIG.Fees / 100)));
  }
  if (rtRetainedUsd > 0) {
    const feeConfig = options.startTimestamp < CAKE_BURN_RATE_CHANGE_TIMESTAMP ? FEE_CONFIG_BEFORE_BURN_RATE_CHANGE : FEE_CONFIG;
    result.dailyFees.addUSDValue(rtRetainedUsd);
    result.dailyUserFees.addUSDValue(rtRetainedUsd);
    result.dailySupplySideRevenue.addUSDValue(rtRetainedUsd * feeConfig.SupplySideRevenue / feeConfig.Fees);
    result.dailyRevenue.addUSDValue(rtRetainedUsd * feeConfig.Revenue / feeConfig.Fees);
    result.dailyProtocolRevenue.addUSDValue(rtRetainedUsd * feeConfig.ProtocolRevenue / feeConfig.Fees);
    result.dailyHoldersRevenue.addUSDValue(rtRetainedUsd * feeConfig.HoldersRevenue / feeConfig.Fees);
  }
}

async function getBscV2Data(options: FetchOptions): Promise<FetchResultV2> {
  const dailyVolume = options.createBalances()

  const emptyResult = () => ({
    dailyVolume,
    ...calculateFeesBalances(dailyVolume, options.startTimestamp),
  });

  const whitelistedTokens = (await getDefaultDexTokensWhitelisted({ chain: options.chain })).map(t => t.toLowerCase());
  if (whitelistedTokens.length === 0) return emptyResult();

  // 4 MB ceiling for SQL parsing — the in-SQL `SETTINGS max_query_size = N`
  // clause is read only AFTER the parser hits the 256 KB default, so the
  // override has to ride on the HTTP `clickhouse_settings` channel.
  const chSettings = { max_query_size: 4194304 } as const;

  // Step 1: discover whitelisted Pancake V2 pairs
  const pairRows = await queryClickhouse<PairRow>(
    buildDiscoverPairsSql(Number(options.api.chainId), PANCAKE_V2_BSC_FACTORY, whitelistedTokens.map(padTokenTo32Bytes)),
    undefined,
    chSettings,
  );
  if (pairRows.length === 0) return emptyResult();

  const pairToTokens: Record<string, { token0: string; token1: string }> = {};
  for (const row of pairRows) {
    const pair = String(row.pair).toLowerCase();
    pairToTokens[pair] = {
      token0: unpadTopic(row.token0_padded),
      token1: unpadTopic(row.token1_padded),
    };
  }
  const pairAddresses = Object.keys(pairToTokens);
  const shortAddresses = Array.from(new Set(pairAddresses.map(shortAddrOf)));

  // Step 2: aggregate Swap event amount-out per pair for the day
  const swapRows = await queryClickhouse<SwapAggRow>(
    buildSwapAggSql(
      Number(options.api.chainId),
      shortAddresses,
      pairAddresses,
      Number(await options.getFromBlock()),
      Number(options.toApi.block),
    ),
    undefined,
    chSettings,
  );

  const rtPairs: RoundTripPair[] = [];
  for (const row of swapRows) {
    const tokens = pairToTokens[String(row.pair).toLowerCase()];
    if (!tokens) continue;
    addBscVolume(dailyVolume, tokens.token0, row.amount0_out);
    addBscVolume(dailyVolume, tokens.token1, row.amount1_out);
    if (row.rt_amount0_out !== '0' || row.rt_amount1_out !== '0') {
      rtPairs.push({
        token0: tokens.token0,
        token1: tokens.token1,
        in0: row.rt_amount0_in,
        in1: row.rt_amount1_in,
        out0: row.rt_amount0_out,
        out1: row.rt_amount1_out,
      });
    }
  }

  const result = emptyResult();
  await addRoundTripRetainedFees(options, result, rtPairs);

  return result;
}

// --- BSC: protocol fee from pairs outside the volume whitelist ---
// Every pair mints the protocol's 8/25 of its fee growth as LP to factory.feeTo() (_mintFee), so pairs left out of
// volume above are counted from that LP, valued at the day's end from their core-asset side.

const TRANSFER_EVENT = 'event Transfer(address indexed from, address indexed to, uint256 value)';
const TRANSFER_TOPIC0 = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const ZERO_TOPIC = padTokenTo32Bytes(ADDRESSES.null);

async function addBscUnlistedPairsFeeShare(options: FetchOptions, v2Stats: any) {
  const feeTo = (await options.toApi.call({ target: PANCAKE_V2_BSC_FACTORY, abi: 'address:feeTo' })).toLowerCase();
  if (feeTo === ADDRESSES.null) return; // protocol fee switched off
  const mints: any[] = await options.getLogs({
    eventAbi: TRANSFER_EVENT,
    topics: [TRANSFER_TOPIC0, ZERO_TOPIC, padTokenTo32Bytes(feeTo)],
    noTarget: true,
    entireLog: true,
  });
  const lpMinted: Record<string, bigint> = {};
  for (const log of mints) {
    if (log.topics.length !== 3 || log.args?.value === undefined) continue; // ERC-721 mints and undecodable logs
    const pair = log.address.toLowerCase();
    lpMinted[pair] = (lpMinted[pair] ?? 0n) + BigInt(log.args.value);
  }
  const candidates = Object.keys(lpMinted);
  if (!candidates.length) throw new Error(`PancakeSwap v2 BSC: no LP minted to feeTo ${feeTo} in the window`);

  // anything can emit a Transfer to feeTo: keep only addresses the factory returns for their own token pair
  const token0s = await options.toApi.multiCall({ abi: 'address:token0', calls: candidates, permitFailure: true });
  const token1s = await options.toApi.multiCall({ abi: 'address:token1', calls: candidates, permitFailure: true });
  if (token0s.every((t: any) => !t)) throw new Error(`PancakeSwap v2 BSC: token0() failed on all ${candidates.length} addresses minting LP to feeTo`);
  const withTokens = candidates.map((pair, i) => ({ pair, token0: token0s[i], token1: token1s[i] })).filter(p => p.token0 && p.token1);
  const factoryPairs = await options.toApi.multiCall({
    target: PANCAKE_V2_BSC_FACTORY,
    abi: 'function getPair(address, address) view returns (address)',
    calls: withTokens.map(p => ({ params: [p.token0, p.token1] })),
  });

  const whitelist = new Set((await getDefaultDexTokensWhitelisted({ chain: options.chain })).map(t => t.toLowerCase()));
  if (!whitelist.size) throw new Error('PancakeSwap v2 BSC: empty token whitelist');
  const blacklist = new Set((await getDexTokensBlacklisted(options)).map(t => t.toLowerCase()));
  const pairs: { pair: string; coreToken: string; coreIndex: number }[] = [];
  withTokens.forEach((p, i) => {
    if (String(factoryPairs[i]).toLowerCase() !== p.pair) return;
    const token0 = p.token0.toLowerCase();
    const token1 = p.token1.toLowerCase();
    if (blacklist.has(token0) || blacklist.has(token1)) return;
    if (whitelist.has(token0) && whitelist.has(token1)) return; // booked from volume
    const core0 = isCoreAsset(options.chain, token0);
    if (core0 === isCoreAsset(options.chain, token1)) return; // priced only against one core asset
    pairs.push({ pair: p.pair, coreToken: core0 ? token0 : token1, coreIndex: core0 ? 0 : 1 });
  });
  if (!pairs.length) return;

  const reserves = await options.toApi.multiCall({ abi: 'function getReserves() view returns (uint112, uint112, uint32)', calls: pairs.map(p => p.pair) });
  const totalSupplies = await options.toApi.multiCall({ abi: 'uint256:totalSupply', calls: pairs.map(p => p.pair) });
  const protocolShare = options.createBalances();
  pairs.forEach((p, i) => {
    const supply = BigInt(totalSupplies[i]);
    // fee LP at half or more of the day-end supply: burned during the day or the other LPs left, so reserves can't value it
    if (lpMinted[p.pair] * 2n >= supply) return;
    // LP holds equal value of both tokens at the pool price, so it is worth twice its core-asset side
    protocolShare.add(p.coreToken, (2n * lpMinted[p.pair] * BigInt(reserves[i][p.coreIndex])) / supply);
  });

  // the minted LP is the protocol's 0.08% of 0.25%: gross it up for fees and split it at the adapter's rates
  const feeConfig = options.startTimestamp < CAKE_BURN_RATE_CHANGE_TIMESTAMP ? FEE_CONFIG_BEFORE_BURN_RATE_CHANGE : FEE_CONFIG;
  const share = (rate: number) => protocolShare.clone(rate / feeConfig.Revenue);
  v2Stats.dailyFees.add(share(feeConfig.Fees));
  v2Stats.dailyUserFees.add(share(feeConfig.UserFees));
  v2Stats.dailySupplySideRevenue.add(share(feeConfig.SupplySideRevenue));
  v2Stats.dailyProtocolRevenue.add(share(feeConfig.ProtocolRevenue));
  v2Stats.dailyHoldersRevenue.add(share(feeConfig.HoldersRevenue));
}

// --- Aptos V2 volume ---
// https://github.com/pancakeswap/pancake-contracts-move — swap module on this account.
// SwapEvent<X, Y> carries amount_*_in and amount_*_out; group by (type, transaction_hash) first with the same 1% round-trip rule as BSC so round trips are excluded from volume and capped at net retained tokens for fees.

const APTOS_SWAP_ACCOUNT = '0xc7efb4076dbe143cbcd98cfaaa929ecfc8f299203dfff63b95ccb6bfe19850fa';
const APTOS_SWAP_EVENT = `${APTOS_SWAP_ACCOUNT}::swap::SwapEvent`;

const pairTokens = (eventType: string): [string, string] => {
  const open = eventType.indexOf('<');
  const close = eventType.lastIndexOf('>');
  if (open < 0 || close < 0 || close <= open) throw new Error(`Unparseable PancakeSwap Aptos swap type: ${eventType}`);
  const inner = eventType.slice(open + 1, close);
  let depth = 0;
  for (let i = 0; i < inner.length; i++) {
    const char = inner[i];
    if (char === '<') depth++;
    else if (char === '>') depth--;
    else if (char === ',' && depth === 0) return [inner.slice(0, i).trim(), inner.slice(i + 1).trim()];
  }
  throw new Error(`Unparseable PancakeSwap Aptos swap type: ${eventType}`);
};

type AptosSwapAggRow = {
  type: string;
  amount_x_out: string;
  amount_y_out: string;
  rt_amount_x_in: string;
  rt_amount_y_in: string;
  rt_amount_x_out: string;
  rt_amount_y_out: string;
};

const fetchAptosVolume: FetchV2 = async (options) => {
  const dailyVolume = options.createBalances();
  const rows: AptosSwapAggRow[] = await queryAllium(`
    WITH tx_swaps AS (
      SELECT
        type,
        transaction_hash,
        COUNT(*) AS swap_count,
        SUM(COALESCE(TRY_CAST(data:amount_x_in::STRING AS DECIMAL(38, 0)), 0)) AS ax_in,
        SUM(COALESCE(TRY_CAST(data:amount_y_in::STRING AS DECIMAL(38, 0)), 0)) AS ay_in,
        SUM(COALESCE(TRY_CAST(data:amount_x_out::STRING AS DECIMAL(38, 0)), 0)) AS ax_out,
        SUM(COALESCE(TRY_CAST(data:amount_y_out::STRING AS DECIMAL(38, 0)), 0)) AS ay_out
      FROM aptos.raw.events
      WHERE block_timestamp >= TO_TIMESTAMP_NTZ(${options.fromTimestamp})
        AND block_timestamp < TO_TIMESTAMP_NTZ(${options.toTimestamp})
        AND account_address = '${APTOS_SWAP_ACCOUNT}'
        AND type LIKE '${APTOS_SWAP_EVENT}<%'
        AND transaction_success = TRUE
      GROUP BY type, transaction_hash
    )
    SELECT
      type,
      CAST(SUM(CASE WHEN is_rt THEN 0 ELSE ax_out END) AS VARCHAR) AS amount_x_out,
      CAST(SUM(CASE WHEN is_rt THEN 0 ELSE ay_out END) AS VARCHAR) AS amount_y_out,
      CAST(SUM(CASE WHEN is_rt THEN ax_in ELSE 0 END) AS VARCHAR) AS rt_amount_x_in,
      CAST(SUM(CASE WHEN is_rt THEN ay_in ELSE 0 END) AS VARCHAR) AS rt_amount_y_in,
      CAST(SUM(CASE WHEN is_rt THEN ax_out ELSE 0 END) AS VARCHAR) AS rt_amount_x_out,
      CAST(SUM(CASE WHEN is_rt THEN ay_out ELSE 0 END) AS VARCHAR) AS rt_amount_y_out
    FROM (
      SELECT
        type,
        ax_in,
        ay_in,
        ax_out,
        ay_out,
        (
          swap_count >= 2
          AND ax_in > 0 AND ax_out > 0 AND ay_in > 0 AND ay_out > 0
          AND ABS(ax_in - ax_out) * 100 <= ax_in + ax_out
          AND ABS(ay_in - ay_out) * 100 <= ay_in + ay_out
        ) AS is_rt
      FROM tx_swaps
    )
    GROUP BY type
  `);

  if (!rows?.length) {
    throw new Error(`PancakeSwap v2 Aptos: no ${APTOS_SWAP_EVENT} rows for ${options.fromTimestamp}-${options.toTimestamp}`);
  }

  const rtPairs: RoundTripPair[] = [];
  for (const row of rows) {
    const [tokenX, tokenY] = pairTokens(row.type);
    if (row.amount_x_out && row.amount_x_out !== '0') dailyVolume.add(tokenX, row.amount_x_out);
    if (row.amount_y_out && row.amount_y_out !== '0') dailyVolume.add(tokenY, row.amount_y_out);
    if ((row.rt_amount_x_out && row.rt_amount_x_out !== '0') || (row.rt_amount_y_out && row.rt_amount_y_out !== '0')) {
      rtPairs.push({
        token0: tokenX,
        token1: tokenY,
        in0: row.rt_amount_x_in || '0',
        in1: row.rt_amount_y_in || '0',
        out0: row.rt_amount_x_out || '0',
        out1: row.rt_amount_y_out || '0',
      });
    }
  }

  const result = {
    dailyVolume,
    ...calculateFeesBalances(dailyVolume, options.startTimestamp),
  };
  await addRoundTripRetainedFees(options, result, rtPairs);

  return result;
};

// --- Fee calculation helpers ---

const calculateFeesBalances = (dailyVolume: sdk.Balances, startTimestamp: number) => {
  const feeConfig = startTimestamp < CAKE_BURN_RATE_CHANGE_TIMESTAMP ? FEE_CONFIG_BEFORE_BURN_RATE_CHANGE : FEE_CONFIG;
  return {
    dailyFees: dailyVolume.clone(feeConfig.Fees / 100),
    dailyUserFees: dailyVolume.clone(feeConfig.UserFees / 100),
    dailyRevenue: dailyVolume.clone(feeConfig.Revenue / 100),
    dailyProtocolRevenue: dailyVolume.clone(feeConfig.ProtocolRevenue / 100),
    dailySupplySideRevenue: dailyVolume.clone(feeConfig.SupplySideRevenue / 100),
    dailyHoldersRevenue: dailyVolume.clone(feeConfig.HoldersRevenue / 100),
  };
};

// --- Main fetch function ---

const fetchV2 = async (options: FetchOptions) => {
  const chainConfig = PROTOCOL_CONFIG[options.chain];

  let v2Stats: any = {};
  
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyUserFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();
  
  if (chainConfig.dataSource === DataSource.LOGS) {
    const logConfig = chainConfig as LogsChainConfig;
    const adapter = getUniV2LogAdapter({
      factory: logConfig.factory,
      eventAbi: ABIS.SWAP_EVENT,
      pairCreatedAbi: ABIS.POOL_CREATE,
      blacklistTokens: await getDexTokensBlacklisted(options),
    });
    const logStats = await adapter(options);
    const fees = calculateFeesBalances(logStats.dailyVolume, options.startTimestamp);
    v2Stats = { ...logStats, ...fees }
  } else if (chainConfig.dataSource === DataSource.CUSTOM && options.chain === CHAIN.APTOS) {
    v2Stats = await fetchAptosVolume(options);
  } else if (chainConfig.dataSource === DataSource.CUSTOM && options.chain === CHAIN.BSC) {
    v2Stats = await getBscV2Data(options);
    await addBscUnlistedPairsFeeShare(options, v2Stats);
  } else throw new Error('Invalid data source');

  dailyVolume.add(v2Stats.dailyVolume);
  dailyFees.add(v2Stats.dailyFees, METRIC.SWAP_FEES);
  dailyUserFees.add(v2Stats.dailyUserFees, METRIC.SWAP_FEES);
  dailyRevenue.add(v2Stats.dailyProtocolRevenue, METRIC.PROTOCOL_REVENUE);
  dailyRevenue.add(v2Stats.dailyHoldersRevenue, METRIC.HOLDERS_REVENUE);
  dailyProtocolRevenue.add(v2Stats.dailyProtocolRevenue, METRIC.PROTOCOL_REVENUE);
  dailySupplySideRevenue.add(v2Stats.dailySupplySideRevenue, METRIC.LP_REVENUE);
  dailyHoldersRevenue.add(v2Stats.dailyHoldersRevenue, METRIC.BUY_BACK_AND_BURN);
  
  return {
    dailyVolume,
    dailyFees,
    dailyUserFees,
    dailyRevenue,
    dailyProtocolRevenue,
    dailySupplySideRevenue,
    dailyHoldersRevenue,
  }
}

// --- Build adapter ---

const ROUND_TRIP_AND_UNLISTED_NOTES = " On BSC and Aptos, same-transaction round trips through a single pair are excluded from volume and their fees are capped at the net tokens retained by the pool. On BSC, pairs with a token outside the volume token lists are counted from the protocol's 0.08% share they pay, valued at the day's end; pairs whose liquidity mostly left that day are excluded.";

const methodology = {
  UserFees: "User pays 0.25% fees on each swap." + ROUND_TRIP_AND_UNLISTED_NOTES,
  ProtocolRevenue: "Treasury receives 0.0225% of each swap since 16 June 2022, 0.03% before." + ROUND_TRIP_AND_UNLISTED_NOTES,
  SupplySideRevenue: "LPs receive 0.17% of the fees." + ROUND_TRIP_AND_UNLISTED_NOTES,
  HoldersRevenue: "0.0575% of each swap is used to buy back and burn CAKE since 16 June 2022, 0.05% before." + ROUND_TRIP_AND_UNLISTED_NOTES,
  Revenue: "All revenue generated comes from user fees." + ROUND_TRIP_AND_UNLISTED_NOTES,
  Fees: "All fees comes from the user." + ROUND_TRIP_AND_UNLISTED_NOTES,
}

const breakdownMethodology = {
  Fees: {
    [METRIC.SWAP_FEES]: 'User pays 0.25% fees on each swap.' + ROUND_TRIP_AND_UNLISTED_NOTES,
  },
  Revenue: {
    [METRIC.PROTOCOL_REVENUE]: 'Treasury receives 0.0225% of each swap since 16 June 2022, 0.03% before.' + ROUND_TRIP_AND_UNLISTED_NOTES,
    [METRIC.HOLDERS_REVENUE]: '0.0575% of each swap is used to buy back and burn CAKE since 16 June 2022, 0.05% before.' + ROUND_TRIP_AND_UNLISTED_NOTES,
  },
  ProtocolRevenue: {
    [METRIC.PROTOCOL_REVENUE]: 'Treasury receives 0.0225% of each swap since 16 June 2022, 0.03% before.' + ROUND_TRIP_AND_UNLISTED_NOTES,
  },
  SupplySideRevenue: {
    [METRIC.LP_REVENUE]: 'LPs receive 0.17% of the fees.' + ROUND_TRIP_AND_UNLISTED_NOTES,
  },
  HoldersRevenue: {
    [METRIC.BUY_BACK_AND_BURN]: '0.0575% of each swap is used to buy back and burn CAKE since 16 June 2022, 0.05% before.' + ROUND_TRIP_AND_UNLISTED_NOTES,
  },
}

const adapterObj: SimpleAdapter = {
  dependencies: [Dependencies.ALLIUM],
  adapter: Object.keys(PROTOCOL_CONFIG).reduce((acc, chain) => {
    acc[chain] = {
      fetch: fetchV2,
      start: PROTOCOL_CONFIG[chain].start,
    };
    return acc;
  }, {} as BaseAdapter),
  methodology,
  breakdownMethodology,
  isExpensiveAdapter: true,
}

export default adapterObj;
