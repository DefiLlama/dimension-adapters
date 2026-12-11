import { getProvider, log } from "@defillama/sdk";
import { SimpleAdapter, FetchOptions } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";
import { getTxReceiptsWithRetry, getTransactionsWithRetry } from "../helpers/getTxReceipts";

// Ladder managers that custody managed Uniswap V3/V4 positions.
// Source: DefiLlama-Adapters/projects/delta-liquidity/index.js (CONFIG.managers).
const MANAGERS: string[] = [
  "0x64680254BF644BBdDe394b95129895c13317FeD4", // v1
  "0xC5941433114BB47a9733CB31a0A3A3dBfF45B418", // v2
  "0x5cA6214227D1195c4b7b4B96847b8966c688295D", // v3
  "0xAC6a35D097bB230EB9966dDd8E5970055a622D98", // v4
  "0x077AF3f17C0ef7Bb04A9882e1955e9C23D2F9e91", // v5
  "0xf321ED71750C3E627a0f435C8950429f231E3497", // v6
  "0x56Bf0F5B26d888b989a9A20eC2164F0CA560836c", // v7
  "0xbCb96b15dC2246D242c879316c86e25e846ad5FB", // v8
  "0x83551A233f6D7b3cb4dEFBF55AbFD887C6811ce4", // v9
];

const FEES_COLLECTED_ABI =
  "event FeesCollected(address indexed owner, uint8 version, uint256 tokenId, uint256 userAmt0, uint256 userAmt1, uint256 fee0, uint256 fee1)";
const TRANSFER_ABI = "event Transfer(address indexed from, address indexed to, uint256 value)";
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

// Buyback wallet that spends ETH/WETH for DELTA; DELTA and WETH on Robinhood Chain.
const BUYBACK_WALLET = "0x266311a44e70363b3d168bcb38cf38cbf2ccc51f";
const DELTA = "0xe8ffd7e24187f72afb08d75b1bb13088a989a791";
const WETH = "0x0bd7d308f8e1639fab988df18a8011f41eacad73";

const LP_FEES_GROSS = "Managed LP Fees";
const LP_FEES_TO_LPS = "Managed LP Fees To LPs";
const LP_FEES_TO_PROTOCOL = "Managed LP Fees To Protocol";

const LOG_OPTS = { entireLog: true, parseLog: true };
const ZERO = 0n;
const DEBUG = Boolean(process.env.DEBUG_MODE || process.env.DEBUG);

const low = (s: any) => String(s).toLowerCase();
const big = (v: any) => BigInt(v.toString());
const topicOf = (address: string) => "0x" + address.toLowerCase().replace("0x", "").padStart(64, "0");

type TransferLog = { token: string; from: string; to: string; value: bigint };
type FeeEvent = {
  version: number;
  tokenId: bigint;
  u0: bigint;
  u1: bigint;
  f0: bigint;
  f1: bigint;
  g0: bigint;
  g1: bigint;
  token0?: string;
  token1?: string;
  native0: boolean;
  pool?: string;
};

const methodology = {
  Fees: "Gross LP fees (LP share plus protocol fee) claimed from Uniswap V3/V4 positions managed by Delta's ladder managers v1-v9, as reported by each FeesCollected event. Range-order settlements are excluded because their 1% is charged on settlement proceeds, not on LP fees.",
  Revenue: "Protocol's cut of collected LP fees (fee0 + fee1). On-chain feeBps is 1% on managers v1-v7 and 7.5% on managers v8-v9; the split is read from each event rather than assumed.",
  SupplySideRevenue: "LP share of collected fees (userAmt0 + userAmt1) returned to the position owners.",
  HoldersRevenue: "ETH/WETH spent by the buyback wallet (0x2663...c51f) to buy DELTA, counted per transaction only when net ETH/WETH out is positive and DELTA flowed into the wallet in the same transaction.",
  ProtocolRevenue: "Protocol fees actually retained, i.e. Revenue minus HoldersRevenue. Can be negative on buyback days.",
};

const breakdownMethodology = {
  Fees: {
    [LP_FEES_GROSS]: "Gross LP fees collected from managed Uniswap V3/V4 positions (LP share plus protocol fee).",
  },
  Revenue: {
    [LP_FEES_TO_PROTOCOL]: "Protocol cut of collected LP fees (fee0 + fee1).",
  },
  SupplySideRevenue: {
    [LP_FEES_TO_LPS]: "LP share of collected fees returned to position owners.",
  },
  HoldersRevenue: {
    [METRIC.TOKEN_BUY_BACK]: "ETH/WETH spent buying DELTA in the buyback wallet.",
  },
  ProtocolRevenue: {
    [LP_FEES_TO_PROTOCOL]: "Protocol fees retained after DELTA buybacks.",
  },
};

const fetch = async (options: FetchOptions) => {
  const { getLogs, createBalances, chain } = options;

  const dailyFees = createBalances();
  const dailySupplySideRevenue = createBalances();
  const dailyRevenue = createBalances();
  const dailyHoldersRevenue = createBalances();

  const addFeeEvent = (e: FeeEvent) => {
    if (e.g0 > ZERO) {
      if (e.native0) {
        dailyFees.addGasToken(e.g0, LP_FEES_GROSS);
        dailySupplySideRevenue.addGasToken(e.u0, LP_FEES_TO_LPS);
        dailyRevenue.addGasToken(e.f0, LP_FEES_TO_PROTOCOL);
      } else {
        dailyFees.add(e.token0 as string, e.g0, LP_FEES_GROSS);
        dailySupplySideRevenue.add(e.token0 as string, e.u0, LP_FEES_TO_LPS);
        dailyRevenue.add(e.token0 as string, e.f0, LP_FEES_TO_PROTOCOL);
      }
    }
    if (e.g1 > ZERO) {
      dailyFees.add(e.token1 as string, e.g1, LP_FEES_GROSS);
      dailySupplySideRevenue.add(e.token1 as string, e.u1, LP_FEES_TO_LPS);
      dailyRevenue.add(e.token1 as string, e.f1, LP_FEES_TO_PROTOCOL);
    }
  };

  const [fromBlock, toBlock] = await Promise.all([options.getFromBlock(), options.getToBlock()]);

  // Gross fees and LP/protocol split, straight from FeesCollected.
  const feeLogs = await getLogs({
    targets: MANAGERS,
    eventAbi: FEES_COLLECTED_ABI,
    fromBlock,
    toBlock,
    ...LOG_OPTS,
  });

  // The manager receives the gross amount (userAmt + fee) of each leg in the same
  // transaction and forwards userAmt to the owner, so incoming transfers resolve the
  // token even for closed positions. Read them from receipts (token address is unknown
  // ahead of time, so a targeted log query is not possible).
  const txHashes = [...new Set(feeLogs.map((l: any) => low(l.transactionHash)))];
  // Every hash comes from a FeesCollected log, so its receipt must contain at least one log.
  // The Robinhood RPC intermittently returns receipts with an empty logs array under burst
  // (this previously dropped fees silently); treat that as a failed fetch, retry, then throw.
  const isValidReceipt = (receipt: any) => Boolean(receipt && Array.isArray(receipt.logs) && receipt.logs.length > 0);
  let receipts = txHashes.length > 0 ? await getTxReceiptsWithRetry(chain, txHashes) : [];
  let invalid = txHashes.filter((_, i) => !isValidReceipt(receipts[i]));
  if (invalid.length > 0) {
    if (DEBUG) log(`delta-liquidity: retrying ${invalid.length}/${txHashes.length} empty/missing receipt(s)`);
    const retried = await getTxReceiptsWithRetry(chain, invalid);
    const byHash = new Map(invalid.map((hash, i) => [hash, retried[i]]));
    receipts = receipts.map((receipt, i) => (isValidReceipt(receipt) ? receipt : byHash.get(txHashes[i]) ?? receipt));
    invalid = txHashes.filter((_, i) => !isValidReceipt(receipts[i]));
  }
  const receiptFailures = invalid.length;
  if (receiptFailures > 0) {
    // Missing/log-less receipts would silently drop real fees during token resolution; fail the
    // window instead of publishing a near-zero value (missing data must throw).
    throw new Error(
      `delta-liquidity: ${receiptFailures}/${txHashes.length} transaction receipt(s) missing or empty at block ${fromBlock}-${toBlock}`
    );
  }
  const transfersByTx = new Map<string, TransferLog[]>();
  for (let i = 0; i < receipts.length; i++) {
    const receipt = receipts[i];
    if (!receipt) continue;
    const list: TransferLog[] = [];
    for (const lg of receipt.logs) {
      if (!lg.topics?.length || low(lg.topics[0]) !== TRANSFER_TOPIC || lg.topics.length < 3) continue;
      list.push({
        token: low(lg.address),
        from: low("0x" + lg.topics[1].slice(26)),
        to: low("0x" + lg.topics[2].slice(26)),
        value: lg.data && lg.data !== "0x" ? BigInt(lg.data) : ZERO,
      });
    }
    // LlamaProvider returns the raw JSON-RPC receipt here, so the tx hash is on
    // `transactionHash` (the typed TransactionReceipt `hash` is absent at runtime).
    // Fall back to the requested hash (receipts are aligned to txHashes) if needed.
    const receiptHash = (receipt as any).transactionHash ?? (receipt as any).hash ?? txHashes[i];
    transfersByTx.set(low(receiptHash), list);
  }

  let unresolvedEvents = 0;
  let resolvedDirect = 0;
  let resolvedViaPool = 0;
  let nativeLegs = 0;
  let poolCallFailures = 0;
  const pending: FeeEvent[] = [];

  for (const item of feeLogs) {
    const manager = low(item.address);
    const args = item.args;
    const incoming = (transfersByTx.get(low(item.transactionHash)) ?? []).filter((t) => t.to === manager);

    const version = Number(args.version);
    const u0 = big(args.userAmt0);
    const u1 = big(args.userAmt1);
    const f0 = big(args.fee0);
    const f1 = big(args.fee1);
    const g0 = u0 + f0;
    const g1 = u1 + f1;

    const matchToken = (amount: bigint): string | undefined => {
      if (amount === ZERO) return undefined;
      const tokens = new Set(incoming.filter((t) => t.value === amount).map((t) => t.token));
      return tokens.size === 1 ? [...tokens][0] : undefined;
    };

    const token1 = matchToken(g1);
    const token0 = matchToken(g0);
    // Only V4 currency0 can be native ETH; unmatched legs on other versions are skipped.
    const native0 = g0 > ZERO && token0 === undefined && version === 2;

    let unresolved =
      (g1 > ZERO && typeof token1 !== "string") ||
      (g0 > ZERO && typeof token0 !== "string" && !native0);
    if (!unresolved) {
      addFeeEvent({ version, tokenId: big(args.tokenId), u0, u1, f0, f1, g0, g1, token0, token1, native0 });
      resolvedDirect++;
      if (native0) nativeLegs++;
      continue;
    }

    const event: FeeEvent = { version, tokenId: big(args.tokenId), u0, u1, f0, f1, g0, g1, token0, token1, native0 };

    // V3 batch harvests can aggregate a leg so it no longer has its own transfer to the
    // manager. The pool is the sender of the leg that did match; read token0()/token1()
    // from it to recover the missing token.
    if (version === 1) {
      let pool: string | undefined;
      if (typeof token0 === "string" && g0 > ZERO) pool = incoming.find((t) => t.token === token0 && t.value === g0)?.from;
      if (!pool && typeof token1 === "string" && g1 > ZERO) pool = incoming.find((t) => t.token === token1 && t.value === g1)?.from;
      if (pool) {
        event.pool = pool;
        pending.push(event);
        continue;
      }
    }

    unresolvedEvents++;
  }

  if (pending.length > 0) {
    const pools = [...new Set(pending.map((e) => e.pool as string))];
    const provider = getProvider(chain);
    const poolTokens = new Map<string, { t0?: string; t1?: string }>();

    // Resolve token0/token1 per pool in isolation: a single malformed or non-pool address
    // must not fail the whole window (multiCall would abort the entire batch).
    for (const pool of pools) {
      let t0: string | undefined;
      let t1: string | undefined;
      try {
        const res = await provider.call({ to: pool, data: "0x0dfe1681" });
        if (res && res !== "0x" && res.length >= 66) t0 = low("0x" + res.slice(26));
      } catch (e) {
        poolCallFailures++;
        if (DEBUG) log(`delta-liquidity: token0() failed for pool ${pool}: ${(e as Error).message}`);
      }
      try {
        const res = await provider.call({ to: pool, data: "0xd21220a7" });
        if (res && res !== "0x" && res.length >= 66) t1 = low("0x" + res.slice(26));
      } catch (e) {
        poolCallFailures++;
        if (DEBUG) log(`delta-liquidity: token1() failed for pool ${pool}: ${(e as Error).message}`);
      }
      if (t0 || t1) poolTokens.set(pool, { t0, t1 });
    }

    for (const event of pending) {
      const pt = poolTokens.get(event.pool as string);
      if (!pt) {
        unresolvedEvents++;
        continue;
      }
      if (event.g0 > ZERO && typeof event.token0 !== "string") event.token0 = pt.t0;
      if (event.g1 > ZERO && typeof event.token1 !== "string") event.token1 = pt.t1;
      const stillUnresolved =
        (event.g1 > ZERO && typeof event.token1 !== "string") ||
        (event.g0 > ZERO && typeof event.token0 !== "string");
      if (stillUnresolved) {
        unresolvedEvents++;
        continue;
      }
      event.native0 = false;
      addFeeEvent(event);
      resolvedViaPool++;
    }
  }

  if (unresolvedEvents > 0) {
    log(`delta-liquidity: skipped ${unresolvedEvents} FeesCollected event(s) with unresolved token(s) at block ${fromBlock}-${toBlock}`);
  }
  if (DEBUG) {
    log(
      `delta-liquidity [debug] blocks ${fromBlock}-${toBlock}: feeLogs=${feeLogs.length} txs=${txHashes.length} ` +
        `receiptFailures=${receiptFailures} resolvedDirect=${resolvedDirect} resolvedViaPool=${resolvedViaPool} ` +
        `nativeLegs=${nativeLegs} poolCallFailures=${poolCallFailures} unresolved=${unresolvedEvents}`
    );
  }

  // DELTA buybacks: strict per-tx rule (net ETH/WETH out > 0 and DELTA in > 0).
  const deltaInByTx = new Map<string, bigint>();
  const wethOutByTx = new Map<string, bigint>();
  const wethInByTx = new Map<string, bigint>();

  const addAmount = (map: Map<string, bigint>, tx: string, amount: bigint) => {
    map.set(tx, (map.get(tx) ?? ZERO) + amount);
  };

  const [deltaLogs, wethOutLogs, wethInLogs] = await Promise.all([
    getLogs({
      target: DELTA,
      eventAbi: TRANSFER_ABI,
      topics: [TRANSFER_TOPIC, null, topicOf(BUYBACK_WALLET)],
      fromBlock,
      toBlock,
      ...LOG_OPTS,
    }),
    getLogs({
      target: WETH,
      eventAbi: TRANSFER_ABI,
      topics: [TRANSFER_TOPIC, topicOf(BUYBACK_WALLET), null],
      fromBlock,
      toBlock,
      ...LOG_OPTS,
    }),
    getLogs({
      target: WETH,
      eventAbi: TRANSFER_ABI,
      topics: [TRANSFER_TOPIC, null, topicOf(BUYBACK_WALLET)],
      fromBlock,
      toBlock,
      ...LOG_OPTS,
    }),
  ]);

  for (const item of deltaLogs) addAmount(deltaInByTx, low(item.transactionHash), big(item.args.value));
  for (const item of wethOutLogs) addAmount(wethOutByTx, low(item.transactionHash), big(item.args.value));
  for (const item of wethInLogs) addAmount(wethInByTx, low(item.transactionHash), big(item.args.value));

  const candidateHashes = [...new Set([...deltaInByTx.keys(), ...wethOutByTx.keys()])];
  if (candidateHashes.length > 0) {
    const txs = await getTransactionsWithRetry(chain, candidateHashes);
    for (const tx of txs) {
      if (!tx || !tx.hash) continue;
      const hash = low(tx.hash);
      const deltaIn = deltaInByTx.get(hash) ?? ZERO;
      if (deltaIn === ZERO) continue;

      const wethOut = wethOutByTx.get(hash) ?? ZERO;
      const wethIn = wethInByTx.get(hash) ?? ZERO;
      const nativeOut = low(tx.from) === BUYBACK_WALLET ? big(tx.value) : ZERO;
      const netEth = nativeOut + wethOut - wethIn;
      if (netEth > ZERO) dailyHoldersRevenue.addGasToken(netEth, METRIC.TOKEN_BUY_BACK);
    }
  }

  const dailyProtocolRevenue = dailyRevenue.clone();
  dailyProtocolRevenue.subtract(dailyHoldersRevenue, LP_FEES_TO_PROTOCOL);

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue,
    dailySupplySideRevenue,
    dailyHoldersRevenue,
  };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  // Buybacks are funded from protocol revenue and can exceed that day's fees collected.
  allowNegativeValue: true,
  // These LP fees originate from Uniswap V3/V4 pools that Uniswap's own listing already counts.
  doublecounted: true,
  fetch,
  chains: [CHAIN.ROBINHOOD],
  start: "2026-08-07",
  methodology,
  breakdownMethodology,
};

export default adapter;
