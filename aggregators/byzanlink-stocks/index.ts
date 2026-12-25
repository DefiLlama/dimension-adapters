import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { addOneToken } from "../../helpers/prices";

// KyberSwap client ids of Byzanlink, lowercase: past swaps carry the old id on-chain, new swaps the new one
const BYZANLINK_SOURCES = new Set([
  "dhgh7VRLtcqZXySwtUwRU5CeFopHsZc7", // old id
  "byzanlink-aggregator", // new id
].map((source) => source.toLowerCase()));
const BYZANLINK_INTEGRATOR = "0x5bf9e1af9eaFe63344FBB3D227503f9EB80D2B17".toLowerCase();

const KYBER_ROUTER = "0x6131B5fae19EA4f9D964eAc0408E4408b66337b5";
const DZAP_ROUTER = "0xF708e11A7C94abdE8f6217B13e6fE39C8b9cC0a6";

const DZAP_SWAP_INFO =
  "(string dex, address callTo, address recipient, address fromToken, address toToken, uint256 fromAmount, uint256 returnToAmount)";
const DZAP_SWAPPED = `event DZapTokenSwapped(bytes32 indexed transactionId, address indexed sender, address indexed integrator, ${DZAP_SWAP_INFO} swapInfo)`;
const DZAP_BATCH_SWAPPED = `event DZapBatchTokenSwapped(bytes32 indexed transactionId, address indexed sender, address indexed integrator, ${DZAP_SWAP_INFO}[] swapInfo)`;

const chainConfig: Record<string, { start: string; kyberRouter?: string; dzapRouter?: string }> = {
  [CHAIN.BASE]: { start: "2026-10-22", kyberRouter: KYBER_ROUTER, dzapRouter: DZAP_ROUTER },
  [CHAIN.ARBITRUM]: { start: "2026-11-19", kyberRouter: KYBER_ROUTER },
  [CHAIN.ROBINHOOD]: { start: "2026-11-19", kyberRouter: KYBER_ROUTER },
  [CHAIN.OPTIMISM]: { start: "2026-11-19", kyberRouter: KYBER_ROUTER },
  [CHAIN.POLYGON]: { start: "2026-11-19", kyberRouter: KYBER_ROUTER },
};

const isByzanlink = (clientData: string) => {
  try {
    const { Source } = JSON.parse(Buffer.from(clientData.slice(2), "hex").toString());
    return typeof Source === "string" && BYZANLINK_SOURCES.has(Source.toLowerCase());
  } catch {
    return false;
  }
};

// wash legs land minutes apart; look past the window edges to pair legs split across fetch windows
const ROUND_TRIP_WINDOW = 60 * 60;

const addKyberVolume = async (options: FetchOptions, dailyVolume: any, router: string) => {
  const [windowFrom, windowTo, fromBlock, toBlock] = await Promise.all([
    options.getFromBlock(),
    options.getToBlock(),
    options.getBlock(options.fromTimestamp - ROUND_TRIP_WINDOW, options.chain, {}),
    options.getBlock(Math.min(options.toTimestamp + ROUND_TRIP_WINDOW, Math.floor(Date.now() / 1000) - 60), options.chain, {}),
  ]);
  const swaps = await options.getLogs({
    target: router,
    eventAbi:
      "event Swapped(address sender, address srcToken, address dstToken, address dstReceiver, uint256 spentAmount, uint256 returnAmount)",
    onlyArgs: false,
    fromBlock,
    toBlock: Math.max(toBlock, windowTo),
  });
  const clientData = await options.getLogs({
    target: router,
    eventAbi: "event ClientData(bytes clientData)",
    onlyArgs: false,
    fromBlock,
    toBlock: Math.max(toBlock, windowTo),
  });

  const byTx = new Map<string, any[]>();
  for (const log of [...swaps, ...clientData]) {
    const tx = log.transactionHash.toLowerCase();
    byTx.set(tx, [...(byTx.get(tx) ?? []), log]);
  }

  const kept: any[] = [];
  for (const logs of byTx.values()) {
    logs.sort((a, b) => a.logIndex - b.logIndex);
    const tagged: any[] = [];
    let pending: any = null;
    for (const log of logs) {
      if (log.args.spentAmount !== undefined) {
        pending = log;
        continue;
      }
      if (pending && isByzanlink(log.args.clientData)) tagged.push(pending);
      pending = null;
    }
    // skip wash trades
    for (const swap of tagged) {
      const isRoundTrip = tagged.some((other) => other !== swap && key(other.args.srcToken) === key(swap.args.dstToken) && key(other.args.dstToken) === key(swap.args.srcToken));
      if (!isRoundTrip) kept.push(swap);
    }
  }

  const washes = findCrossTxRoundTrips(kept, windowFrom - fromBlock);
  const inWindow = (log: any) => log.blockNumber >= windowFrom && log.blockNumber <= windowTo;
  for (const { args: swap } of kept.filter((log) => inWindow(log) && !washes.has(log))) {
    addOneToken({
      balances: dailyVolume,
      token0: swap.srcToken,
      amount0: swap.spentAmount,
      token1: swap.dstToken,
      amount1: swap.returnAmount,
      label: "KyberSwap",
    });
  }
};

const key = (t: string) => t.toLowerCase();

// Round trips split across transactions: a wallet buys a token, then sells the same amount back in a later tx.
// Pairs a swap with a later opposite swap by the same receiver, within maxBlockGap, when the amount sold matches the amount bought
// and the round trip returns about what was spent (near-zero profit).
export const findCrossTxRoundTrips = (swaps: any[], maxBlockGap: number) => {
  const ordered = [...swaps].sort((a, b) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex);
  const matched = new Set<any>();
  ordered.forEach((buy, i) => {
    if (matched.has(buy)) return;
    const bought = BigInt(buy.args.returnAmount);
    const spent = BigInt(buy.args.spentAmount);
    const sell = ordered.slice(i + 1).find((other) =>
      !matched.has(other) &&
      other.blockNumber - buy.blockNumber <= maxBlockGap &&
      key(other.args.dstReceiver) === key(buy.args.dstReceiver) &&
      key(other.args.srcToken) === key(buy.args.dstToken) &&
      key(other.args.dstToken) === key(buy.args.srcToken) &&
      isSameAmount(BigInt(other.args.spentAmount), bought) &&
      isSameAmount(BigInt(other.args.returnAmount), spent));
    if (!sell) return;
    matched.add(buy);
    matched.add(sell);
  });
  return matched;
};

const ROUND_TRIP_TOLERANCE_BPS = 100n;
const isSameAmount = (a: bigint, b: bigint) => {
  const diff = a > b ? a - b : b - a;
  return diff * 10_000n <= (a > b ? a : b) * ROUND_TRIP_TOLERANCE_BPS;
};

export const addDzapVolume = async (options: FetchOptions, dailyVolume: any, router: string = DZAP_ROUTER) => {
  const single = await options.getLogs({ target: router, eventAbi: DZAP_SWAPPED, onlyArgs: true });
  const batch = await options.getLogs({ target: router, eventAbi: DZAP_BATCH_SWAPPED, onlyArgs: true });

  const swapInfos = [
    ...single
      .filter((args: any) => args.integrator.toLowerCase() === BYZANLINK_INTEGRATOR)
      .map((args: any) => args.swapInfo),
    ...batch
      .filter((args: any) => args.integrator.toLowerCase() === BYZANLINK_INTEGRATOR)
      .flatMap((args: any) => args.swapInfo),
  ];
  for (const swapInfo of swapInfos) {
    addOneToken({
      balances: dailyVolume,
      token0: swapInfo.fromToken,
      amount0: swapInfo.fromAmount,
      token1: swapInfo.toToken,
      amount1: swapInfo.returnToAmount,
      label: "DZap",
    });
  }
};

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const { kyberRouter, dzapRouter } = chainConfig[options.chain];
  if (kyberRouter) await addKyberVolume(options, dailyVolume, kyberRouter);
  if (dzapRouter) await addDzapVolume(options, dailyVolume, dzapRouter);
  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  doublecounted: true,
  methodology: {
    Volume: "Value of token swaps made on Byzanlink, routed through KyberSwap or DZap, priced on one side of each swap. Wash trades through KyberSwap (round trips by the same wallet, within or across transactions) are excluded.",
  },
  breakdownMethodology: {
    Volume: {
      KyberSwap: "Swaps routed through the KyberSwap MetaAggregationRouterV2 with a Byzanlink source, excluding wash trades (a wallet buying a token and selling the same amount back).",
      DZap: "Swaps routed through the DZap router with the Byzanlink integrator.",
    },
  },
};

export default adapter;
