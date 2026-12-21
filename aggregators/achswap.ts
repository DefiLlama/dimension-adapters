import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";
import { getTxReceiptsWithRetry } from "../helpers/getTxReceipts";
import { isCoreAsset } from "../helpers/prices";

// AchSwap DEX aggregator executors on Arc Mainnet (chainId 5042).
// All versions emit the same Executed event once per swap (covering multi-hop, split, and gasless swaps).
const EXECUTORS = [
  "0x1B844738455b8060D12839331b35893526E9d314", // AchRouteExecutor v1 (active 2026-10-01 to 2026-10-20; first swap block 23639205)
  "0xF69036De0e32566CfF7C79c29229D441cdE3e48E", // AchRouteExecutorV2 (active since 2026-10-20)
  "0xC78789b1c32DF7Dc2d92CE5795777AC5F3E0c1Cb", // AchRouteExecutorV3 (active since 2026-12-13)
];

// Gasless swap contracts: each swap goes to one of the executors above or to KyberSwap's router.
const GASLESS_EXECUTORS = [
  "0x5D5B486D032Da0B9d02651375CEe1107D40bef0b", // AchSponsoredExecutorV3
  "0xc71698D0992749315BE73D23F23F1876A3997643", // AchSponsoredExecutorV5
];

// Non-custodial Limit Orders on Arc Mainnet (deployed 2026-12-15, block 36523413):
// Verbatim 1inch OrderMixin v4.3.5 + AchFeeTaker / AchFeeTakerV2 (protocol fee paid to the AchSwap treasury Safe).
// Every AchSwap limit order sets order.receiver to the active fee taker so it receives gross takingAmount
// from the taker (AchLimitFiller or any permissionless keeper), forwards the protocol fee to TREASURY, and pays net output to the maker.
const LIMIT_ORDER_PROTOCOL = "0x00000000889E547Cee4774354dF428D4eD9C2aeB";
const LIMIT_FEE_TAKERS = [
  "0xA197E93A67A33ADcB071B83f574c736Cd3752259", // AchFeeTaker v1 (active 2026-12-15 to 2026-12-21, 0.05%)
  "0x00000000c937a3d8ae5260F563C043f336612407", // AchFeeTakerV2 (active since 2026-12-21, cross-chain CreateX CREATE3, 0.01% governed up to 0.50%)
];
const LIMIT_ORDERS_START_TS = 1_797_354_000; // 2026-12-15T17:00:00Z (deployed at 17:14:03Z)

// Arc's native USDC precompile mirrors every 6-decimal ERC-20 USDC (0x3600...) Transfer as a second 18-decimal
// Transfer log from this system emitter; exclude it so USDC limit fills and fees are never double-counted.
const ARC_NATIVE_USDC_MIRROR = "0xfffffffffffffffffffffffffffffffffffffffe";

// Emitted once at the end of every swap on AchRouteExecutor.
// On Arc, native USDC (address(0)) has 18 decimals while ERC-20 USDC (0x3600...) has 6 decimals.
// protocolFee is taken in tokenOut and sent to AchSwap's treasury Safe.
// partnerFee is taken in tokenOut and sent to partnerRecipient: AchSwap's gasless sponsorship fee when that is the treasury Safe,
// otherwise an optional Developer API integrator fee (0-100 bps).
const EXECUTED_EVENT =
  "event Executed(address indexed payer, address indexed recipient, address indexed tokenOut, address tokenIn, uint256 amountIn, uint256 grossOut, uint256 netOut, uint256 protocolFee, address partnerRecipient, uint256 partnerFee, bytes32 routeHash)";

const GASLESS_EXECUTED_EVENT =
  "event SponsoredExecuted(address indexed user, address indexed tokenIn, address indexed tokenOut, uint256 amountIn, uint256 netOut, address recipient, address target, uint256 nonce)";

const ORDER_FILLED_EVENT =
  "event OrderFilled(bytes32 orderHash, uint256 remainingAmount)";

const TRANSFER_EVENT =
  "event Transfer(address indexed from, address indexed to, uint256 value)";

const TRANSFER_TOPIC =
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

const TREASURY = "0x0dbd33291b0bc85e75465d0d7f261b4cf758bcf0"; // AchSwap treasury Safe

const NATIVE = ADDRESSES.null;
const PROTOCOL_SWAP_FEES = "Protocol Swap Fees";
const GASLESS_SWAP_FEES = "Gasless Swap Fees";
const LIMIT_ORDER_FEES = "Limit Order Fees";
const PARTNER_FEES = "Partner Fees";

const isNative = (token: string) => token.toLowerCase() === NATIVE;
const isPricedAsset = (chain: string, token: string) => isNative(token) || isCoreAsset(chain, token);
const padAddress = (address: string) => "0x" + address.toLowerCase().slice(2).padStart(64, "0");
const topicToAddress = (topic: string) => "0x" + topic.slice(26).toLowerCase();

const addTokenAmount = (
  balances: ReturnType<FetchOptions["createBalances"]>,
  token: string,
  amount: bigint,
  label?: string
) => {
  if (amount <= 0n) return;
  if (isNative(token)) {
    balances.addGasToken(amount, label);
  } else {
    balances.add(token, amount, label);
  }
};

// Count one side per swap: prefer input when it is native USDC or a core Arc asset, otherwise output.
const addSwapVolume = (
  balances: ReturnType<FetchOptions["createBalances"]>,
  chain: string,
  tokenIn: string,
  amountIn: bigint,
  tokenOut: string,
  amountOut: bigint
) => {
  if (!isPricedAsset(chain, tokenIn) && isPricedAsset(chain, tokenOut)) {
    addTokenAmount(balances, tokenOut, amountOut);
  } else {
    addTokenAmount(balances, tokenIn, amountIn);
  }
};

const isAchSwapExecutor = (address: string) =>
  EXECUTORS.some((executor) => executor.toLowerCase() === address.toLowerCase());

// For limit order fills whose takerAsset is not a core Arc asset, recover the makerAsset leg from the tx receipt
// so fills funded with a core asset (e.g. USDC -> non-core token via KyberSwap or an external bot) price cleanly.
const findLimitMakerLeg = (receipt: any, taker: string, takerAsset: string, feeTakerLc: string, fillLogIndex: number) => {
  const logs = Array.isArray(receipt?.logs) ? receipt.logs : [];
  const logIdx = (l: any) => Number(l.logIndex ?? l.index ?? 0);

  // AchFeeTaker / AchFeeTakerV2 pays net output to the maker right after receiving takerAsset from the taker.
  let maker: string | null = null;
  for (const l of logs) {
    if (logIdx(l) <= fillLogIndex) continue;
    if (l.topics?.[0] !== TRANSFER_TOPIC || l.topics.length < 3) continue;
    if (String(l.address).toLowerCase() !== takerAsset) continue;
    if (topicToAddress(l.topics[1]) !== feeTakerLc) continue;
    const to = topicToAddress(l.topics[2]);
    if (to !== TREASURY) {
      maker = to;
      break;
    }
  }
  if (!maker) return null;

  // OrderMixin._fill transfers makerAsset from maker -> taker before takerInteraction and taker -> AchFeeTaker.
  for (let i = logs.length - 1; i >= 0; i--) {
    const l = logs[i];
    if (logIdx(l) >= fillLogIndex) continue;
    if (l.topics?.[0] !== TRANSFER_TOPIC || l.topics.length < 3) continue;
    const tok = String(l.address).toLowerCase();
    if (tok === ARC_NATIVE_USDC_MIRROR || tok === takerAsset) continue;
    if (topicToAddress(l.topics[1]) === maker && topicToAddress(l.topics[2]) === taker) {
      const amount = BigInt(l.data);
      if (amount > 0n) return { token: tok, amount };
    }
  }
  return null;
};

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const queryLimitOrders = options.toTimestamp >= LIMIT_ORDERS_START_TS;

  const [logs, gaslessLogs, orderFilledLogs] = await Promise.all([
    options.getLogs({
      targets: EXECUTORS,
      eventAbi: EXECUTED_EVENT,
      entireLog: true,
    }),
    options.getLogs({
      targets: GASLESS_EXECUTORS,
      eventAbi: GASLESS_EXECUTED_EVENT,
    }),
    queryLimitOrders
      ? options.getLogs({
          target: LIMIT_ORDER_PROTOCOL,
          eventAbi: ORDER_FILLED_EVENT,
          entireLog: true,
        })
      : Promise.resolve([]),
  ]);

  const executedTxHashes = new Set<string>();

  for (const rawLog of logs) {
    const log = rawLog.args ?? rawLog;
    if (rawLog.transactionHash) {
      executedTxHashes.add(String(rawLog.transactionHash).toLowerCase());
    }

    const tokenIn = String(log.tokenIn);
    const tokenOut = String(log.tokenOut);
    const amountIn = BigInt(log.amountIn);
    const grossOut = BigInt(log.grossOut);
    const protocolFee = BigInt(log.protocolFee);
    const partnerFee = BigInt(log.partnerFee);

    addSwapVolume(dailyVolume, options.chain, tokenIn, amountIn, tokenOut, grossOut);

    if (protocolFee > 0n) {
      addTokenAmount(dailyFees, tokenOut, protocolFee, PROTOCOL_SWAP_FEES);
      addTokenAmount(dailyRevenue, tokenOut, protocolFee, PROTOCOL_SWAP_FEES);
      addTokenAmount(dailyProtocolRevenue, tokenOut, protocolFee, PROTOCOL_SWAP_FEES);
    }

    if (partnerFee > 0n) {
      if (String(log.partnerRecipient).toLowerCase() === TREASURY) {
        addTokenAmount(dailyFees, tokenOut, partnerFee, GASLESS_SWAP_FEES);
        addTokenAmount(dailyRevenue, tokenOut, partnerFee, GASLESS_SWAP_FEES);
        addTokenAmount(dailyProtocolRevenue, tokenOut, partnerFee, GASLESS_SWAP_FEES);
      } else {
        addTokenAmount(dailyFees, tokenOut, partnerFee, PARTNER_FEES);
        addTokenAmount(dailySupplySideRevenue, tokenOut, partnerFee, PARTNER_FEES);
      }
    }
  }

  for (const log of gaslessLogs) {
    if (isAchSwapExecutor(log.target)) continue; // already counted from its Executed event
    addSwapVolume(dailyVolume, options.chain, log.tokenIn, BigInt(log.amountIn), log.tokenOut, BigInt(log.netOut));
  }

  if (orderFilledLogs.length > 0) {
    const filledTxHashes = new Set(
      orderFilledLogs
        .map((l: any) => String(l.transactionHash ?? "").toLowerCase())
        .filter(Boolean)
    );

    const feeTakerLogGroups = await Promise.all(
      LIMIT_FEE_TAKERS.map(async (feeTaker) => {
        const [inTransfers, feeTransfers] = await Promise.all([
          options.getLogs({
            noTarget: true,
            eventAbi: TRANSFER_EVENT,
            topics: [TRANSFER_TOPIC, null, padAddress(feeTaker)] as unknown as string[],
            entireLog: true,
            allowParseFailure: true, // ERC-721 Transfers share topic0 and do not decode
          }),
          options.getLogs({
            noTarget: true,
            eventAbi: TRANSFER_EVENT,
            topics: [TRANSFER_TOPIC, padAddress(feeTaker), padAddress(TREASURY)] as unknown as string[],
            entireLog: true,
            allowParseFailure: true,
          }),
        ]);
        return { feeTakerLc: feeTaker.toLowerCase(), inTransfers, feeTransfers };
      })
    );

    // Limit order protocol fee paid by AchFeeTaker (0.05% v1) / AchFeeTakerV2 (0.01% governed) to the AchSwap treasury Safe
    // (always net-new: AchRouteExecutorV3 takes 0% regular fee, so even fills routed through it emit 0 fee on Executed).
    for (const { feeTransfers } of feeTakerLogGroups) {
      for (const log of feeTransfers) {
        if (!log.args) continue;
        const token = String(log.address).toLowerCase();
        const txHash = String(log.transactionHash ?? "").toLowerCase();
        if (token === ARC_NATIVE_USDC_MIRROR || !filledTxHashes.has(txHash)) continue;
        const feeAmount = BigInt(log.args.value);
        addTokenAmount(dailyFees, token, feeAmount, LIMIT_ORDER_FEES);
        addTokenAmount(dailyRevenue, token, feeAmount, LIMIT_ORDER_FEES);
        addTokenAmount(dailyProtocolRevenue, token, feeAmount, LIMIT_ORDER_FEES);
      }
    }

    // Gross limit order fill volume entering AchFeeTaker / AchFeeTakerV2; skip txs that already emitted Executed
    // on AchRouteExecutor to prevent double-counting fills routed through AchSwap's own executor.
    const unpricedFills: Array<{
      txHash: string;
      taker: string;
      takerAsset: string;
      feeTakerLc: string;
      takingAmount: bigint;
      logIndex: number;
    }> = [];

    for (const { feeTakerLc, inTransfers } of feeTakerLogGroups) {
      for (const log of inTransfers) {
        if (!log.args) continue;
        const takerAsset = String(log.address).toLowerCase();
        const txHash = String(log.transactionHash ?? "").toLowerCase();
        if (takerAsset === ARC_NATIVE_USDC_MIRROR || !filledTxHashes.has(txHash)) continue;
        if (executedTxHashes.has(txHash)) continue; // already counted from inner Executed event

        const takingAmount = BigInt(log.args.value);
        if (takingAmount <= 0n) continue;

        if (isPricedAsset(options.chain, takerAsset)) {
          addTokenAmount(dailyVolume, takerAsset, takingAmount);
        } else {
          unpricedFills.push({
            txHash,
            taker: String(log.args.from).toLowerCase(),
            takerAsset,
            feeTakerLc,
            takingAmount,
            logIndex: Number(log.logIndex ?? log.index ?? 0),
          });
        }
      }
    }

    if (unpricedFills.length > 0) {
      const uniqueHashes = [...new Set(unpricedFills.map((f) => f.txHash))];
      const receipts = await getTxReceiptsWithRetry(options.chain, uniqueHashes);
      const receiptByHash = new Map<string, any>();
      uniqueHashes.forEach((h, i) => {
        if (receipts[i]) receiptByHash.set(h, receipts[i]);
      });

      for (const fill of unpricedFills) {
        const receipt = receiptByHash.get(fill.txHash);
        const makerLeg = receipt
          ? findLimitMakerLeg(receipt, fill.taker, fill.takerAsset, fill.feeTakerLc, fill.logIndex)
          : null;
        if (makerLeg) {
          addSwapVolume(dailyVolume, options.chain, makerLeg.token, makerLeg.amount, fill.takerAsset, fill.takingAmount);
        } else {
          addTokenAmount(dailyVolume, fill.takerAsset, fill.takingAmount);
        }
      }
    }
  }

  return {
    dailyVolume,
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue,
    dailySupplySideRevenue,
  };
};

const methodology = {
  Volume:
    "Total swap volume routed through AchSwap's on-chain route executors (AchRouteExecutor v1, V2 and V3) on Arc, gasless swaps via AchSponsoredExecutor, and non-custodial limit order fills settled through AchLimitOrderProtocol and AchFeeTaker / AchFeeTakerV2 (since 2026-12-15), counted once per trade using the input side (or output side when only the output is native USDC or a core Arc asset). Gasless swaps and limit order fills routed through AchRouteExecutor are deduplicated against the inner Executed event; fills routed through KyberSwap also appear in KyberSwap's volume.",
  Fees:
    "Aggregator and limit order fees collected on-chain: AchSwap's protocol swap fee (25 bps from 2026-10-01, 12 bps from 2026-11-23, 0 since 2026-12-03), the gasless sponsorship fee on gasless swaps, the limit order fill fee collected by AchFeeTaker (0.05% from 2026-12-15) and AchFeeTakerV2 (0.01% from 2026-12-21, capped at 0.50%), and optional partner integrator fees (0-100 bps). Underlying DEX pool fees are excluded.",
  Revenue:
    "AchSwap's protocol swap fee, gasless sponsorship fee, and limit order fill fee, all kept by the AchSwap treasury Safe.",
  ProtocolRevenue:
    "All of AchSwap's protocol swap fee, gasless sponsorship fee, and limit order fee, sent directly to the AchSwap treasury Safe.",
  SupplySideRevenue:
    "Optional partner integrator fees (0-100 bps) paid directly to Developer API partner fee recipients on-chain.",
};

const breakdownMethodology = {
  Fees: {
    [PROTOCOL_SWAP_FEES]:
      "Protocol fee deducted from swap output by AchSwap's route executors (25 bps until 2026-11-23, 12 bps until 2026-12-03, 0 since).",
    [GASLESS_SWAP_FEES]:
      "Sponsorship fee AchSwap charges on gasless swaps, deducted from swap output and paid to the AchSwap treasury Safe.",
    [LIMIT_ORDER_FEES]:
      "Protocol fee collected on non-custodial limit order fills by AchFeeTaker (0.05% from 2026-12-15) and AchFeeTakerV2 (0.01% from 2026-12-21, capped at 0.50%) and sent directly to the AchSwap treasury Safe.",
    [PARTNER_FEES]:
      "Optional integrator fee (0-100 bps) set by Developer API partners and paid out of swap output.",
  },
  Revenue: {
    [PROTOCOL_SWAP_FEES]:
      "Protocol swap fee retained by the AchSwap treasury Safe.",
    [GASLESS_SWAP_FEES]:
      "Gasless sponsorship fee retained by the AchSwap treasury Safe.",
    [LIMIT_ORDER_FEES]:
      "Limit order fill fee retained by the AchSwap treasury Safe.",
  },
  ProtocolRevenue: {
    [PROTOCOL_SWAP_FEES]:
      "Protocol swap fee retained by the AchSwap treasury Safe.",
    [GASLESS_SWAP_FEES]:
      "Gasless sponsorship fee retained by the AchSwap treasury Safe.",
    [LIMIT_ORDER_FEES]:
      "Limit order fill fee retained by the AchSwap treasury Safe.",
  },
  SupplySideRevenue: {
    [PARTNER_FEES]:
      "Integrator fees paid directly to Developer API partner recipients.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ARC],
  start: "2026-10-01",
  methodology,
  breakdownMethodology,
};

export default adapter;
