import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";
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

// Emitted once at the end of every swap on AchRouteExecutor.
// On Arc, native USDC (address(0)) has 18 decimals while ERC-20 USDC (0x3600...) has 6 decimals.
// protocolFee is taken in tokenOut and sent to AchSwap's treasury Safe.
// partnerFee is taken in tokenOut and sent to partnerRecipient: AchSwap's gasless sponsorship fee when that is the treasury Safe,
// otherwise an optional Developer API integrator fee (0-100 bps).
const EXECUTED_EVENT =
  "event Executed(address indexed payer, address indexed recipient, address indexed tokenOut, address tokenIn, uint256 amountIn, uint256 grossOut, uint256 netOut, uint256 protocolFee, address partnerRecipient, uint256 partnerFee, bytes32 routeHash)";

const GASLESS_EXECUTED_EVENT =
  "event SponsoredExecuted(address indexed user, address indexed tokenIn, address indexed tokenOut, uint256 amountIn, uint256 netOut, address recipient, address target, uint256 nonce)";

const TREASURY = "0x0dbd33291b0bc85e75465d0d7f261b4cf758bcf0"; // AchSwap treasury Safe

const NATIVE = ADDRESSES.null;
const PROTOCOL_SWAP_FEES = "Protocol Swap Fees";
const GASLESS_SWAP_FEES = "Gasless Swap Fees";
const PARTNER_FEES = "Partner Fees";

const isNative = (token: string) => token.toLowerCase() === NATIVE;

const addTokenAmount = (balances: ReturnType<FetchOptions["createBalances"]>, token: string, amount: bigint, label?: string) => {
  if (amount <= 0n) return;
  if (isNative(token)) {
    balances.addGasToken(amount, label);
  } else {
    balances.add(token, amount, label);
  }
};

// Count one side per swap: prefer input when it is native USDC or a core Arc asset, otherwise output.
const addSwapVolume = (balances: ReturnType<FetchOptions["createBalances"]>, chain: string, tokenIn: string, amountIn: bigint, tokenOut: string, amountOut: bigint) => {
  const isPriced = (token: string) => isNative(token) || isCoreAsset(chain, token);
  if (!isPriced(tokenIn) && isPriced(tokenOut)) {
    addTokenAmount(balances, tokenOut, amountOut);
  } else {
    addTokenAmount(balances, tokenIn, amountIn);
  }
};

const isAchSwapExecutor = (address: string) => EXECUTORS.some((executor) => executor.toLowerCase() === address.toLowerCase());

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const logs = await options.getLogs({
    targets: EXECUTORS,
    eventAbi: EXECUTED_EVENT,
  });
  const gaslessLogs = await options.getLogs({
    targets: GASLESS_EXECUTORS,
    eventAbi: GASLESS_EXECUTED_EVENT,
  });

  for (const log of logs) {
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
    "Total swap volume routed through AchSwap's on-chain route executors (AchRouteExecutor v1, V2 and V3) on Arc, counted once per swap using the input side (or output side when only the output is native USDC or a core Arc asset). Includes gasless swaps that AchSwap routes through KyberSwap, which also appear in KyberSwap's volume.",
  Fees:
    "Aggregator fees deducted from swap output by AchSwap's route executors: AchSwap's protocol fee (25 bps from 2026-10-01, 12 bps from 2026-11-23, 0 since 2026-12-03), the gasless sponsorship fee AchSwap charges on gasless swaps, and any optional partner integrator fee (0-100 bps). Underlying DEX pool fees are excluded.",
  Revenue:
    "AchSwap's protocol fee and gasless sponsorship fee, both kept by the AchSwap treasury Safe.",
  ProtocolRevenue:
    "All of AchSwap's protocol fee and gasless sponsorship fee, sent to the AchSwap treasury Safe.",
  SupplySideRevenue:
    "Optional partner integrator fees (0-100 bps) paid directly to Developer API partner fee recipients on-chain.",
};

const breakdownMethodology = {
  Fees: {
    [PROTOCOL_SWAP_FEES]:
      "Protocol fee deducted from swap output by AchSwap's route executors (25 bps until 2026-11-23, 12 bps until 2026-12-03, 0 since).",
    [GASLESS_SWAP_FEES]:
      "Sponsorship fee AchSwap charges on gasless swaps, deducted from swap output and paid to the AchSwap treasury Safe.",
    [PARTNER_FEES]:
      "Optional integrator fee (0-100 bps) set by Developer API partners and paid out of swap output.",
  },
  Revenue: {
    [PROTOCOL_SWAP_FEES]:
      "Protocol swap fee retained by the AchSwap treasury Safe.",
    [GASLESS_SWAP_FEES]:
      "Gasless sponsorship fee retained by the AchSwap treasury Safe.",
  },
  ProtocolRevenue: {
    [PROTOCOL_SWAP_FEES]:
      "Protocol swap fee retained by the AchSwap treasury Safe.",
    [GASLESS_SWAP_FEES]:
      "Gasless sponsorship fee retained by the AchSwap treasury Safe.",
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
