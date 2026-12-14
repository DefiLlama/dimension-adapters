import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";
import { isCoreAsset } from "../helpers/prices";

interface ChainContracts {
  start: string;
  // All historical and active AchRouteExecutor deployments (kept intact across upgrades so
  // historical backfills and gradual cutovers never drop swaps).
  executors: string[];
  // Active and historical AchSponsoredExecutor deployments emitting SponsoredExecuted(..., uint256 nonce).
  sponsored: string[];
  // Legacy AchSponsoredExecutorV2 on Arc emitting SponsoredExecuted without the trailing nonce field.
  sponsoredLegacy?: string[];
}

const CHAIN_CONFIG: Record<string, ChainContracts> = {
  [CHAIN.ARC]: {
    start: "2026-09-22",
    executors: [
      "0x1B844738455b8060D12839331b35893526E9d314", // AchRouteExecutor v1 (active 2026-10-01 to 2026-10-20; first swap block 23639205)
      "0xF69036De0e32566CfF7C79c29229D441cdE3e48E", // AchRouteExecutorV2 (active 2026-10-20 to 2026-12-09)
      "0xC78789b1c32DF7Dc2d92CE5795777AC5F3E0c1Cb", // AchRouteExecutorV3 (active since 2026-12-09)
    ],
    sponsored: [
      "0x5D5B486D032Da0B9d02651375CEe1107D40bef0b", // AchSponsoredExecutorV3 (active 2026-10-01 to 2026-12-09)
      "0xEA51Cc2E31D90A90fcb70FA6f487571E26358d8A", // AchSponsoredExecutorV4 (active 2026-12-09 to 2026-12-14)
      "0xc71698D0992749315BE73D23F23F1876A3997643", // AchSponsoredExecutorV5 (zero-approval gasless, active since 2026-12-14)
    ],
    sponsoredLegacy: [
      "0x114FFB915eF00173D1c986c6FF5d445175622442", // AchSponsoredExecutorV2 (active 2026-09-22 to 2026-10-01)
    ],
  },
  [CHAIN.BASE]: {
    start: "2026-12-10",
    executors: [
      "0xA5187aA59AECe57aB22F633ABb2BFE9F30036102", // AchRouteExecutorBase initial 6-adapter release
      "0x055Fd3fA7bcEdA2c2Ef237175E023bee0b3da5e9", // AchRouteExecutorBase 19-adapter release (2026-12-10)
      "0x57F8C5C1950E70162778EE9643A9455D830407e1", // AchRouteExecutorBase 23-adapter release (active since 2026-12-11)
    ],
    sponsored: [
      "0x75DF8C95b31F0Dac9a68720C072f3d5da40Aa784", // AchSponsoredExecutorBaseV5 (zero-approval gasless, active since 2026-12-14)
    ],
  },
};

// Emitted once at the end of every swap on AchRouteExecutor (V1/V2/V3 on Arc and AchRouteExecutorBase on Base).
// On Arc, native USDC (address(0)) has 18 decimals while ERC-20 USDC (0x3600...) has 6 decimals.
// On Base, native ETH (address(0)) has 18 decimals (wrapped/unwrapped via WETH9 inside the executor).
// protocolFee was 25 bps (2026-10-01), lowered to 12 bps (2026-11-23), and lowered to 0 bps (0%) on 2026-12-03
// for regular & Developer API swaps (Base launched at 0 bps). Gasless swaps routed through AchRouteExecutor
// collect AchSwap's gasless sponsorship fee (flat or dynamic curve) to the AchSwap treasury Safe via partnerFee.
// Third-party Developer API integrators may set an optional partnerFee (0-100 bps) paid to their own partnerRecipient.
const EXECUTED_EVENT =
  "event Executed(address indexed payer, address indexed recipient, address indexed tokenOut, address tokenIn, uint256 amountIn, uint256 grossOut, uint256 netOut, uint256 protocolFee, address partnerRecipient, uint256 partnerFee, bytes32 routeHash)";

// Emitted once per gasless swap on AchSponsoredExecutorV3/V4/V5 (Arc) and AchSponsoredExecutorBaseV5 (Base).
const SPONSORED_EXECUTED_EVENT =
  "event SponsoredExecuted(address indexed user, address indexed tokenIn, address indexed tokenOut, uint256 amountIn, uint256 netOut, address recipient, address target, uint256 nonce)";

// Legacy AchSponsoredExecutorV2 (Arc, 2026-09-22 to 2026-10-01) emitted the same event without nonce.
const SPONSORED_EXECUTED_LEGACY_EVENT =
  "event SponsoredExecuted(address indexed user, address indexed tokenIn, address indexed tokenOut, uint256 amountIn, uint256 netOut, address recipient, address target)";

// AchSwap treasury Safe (Arc & Base) and prior Arc fee recipient (until 2026-09-23).
// When partnerRecipient is one of these addresses, partnerFee is AchSwap protocol revenue (gasless sponsorship fee),
// not third-party Developer API partner supply-side revenue.
const TREASURY_RECIPIENTS = new Set([
  "0x0dbd33291b0bc85e75465d0d7f261b4cf758bcf0",
  "0x5820cdcee868f395eb26fa9b00123f4b7530dc11",
]);

const NATIVE_ZERO = ADDRESSES.null.toLowerCase();
const NATIVE_EEEE = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

const PROTOCOL_SWAP_FEES = "Protocol Swap Fees";
const GASLESS_SWAP_FEES = "Gasless Swap Fees";
const PARTNER_FEES = "Partner Fees";

const isNative = (token: string) => {
  const low = token.toLowerCase();
  return low === NATIVE_ZERO || low === NATIVE_EEEE;
};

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

const addOneSidedVolume = (
  balances: ReturnType<FetchOptions["createBalances"]>,
  chain: string,
  tokenIn: string,
  amountIn: bigint,
  tokenOut: string,
  amountOut: bigint
) => {
  if (isNative(tokenIn) || isCoreAsset(chain, tokenIn)) {
    addTokenAmount(balances, tokenIn, amountIn);
  } else if (isNative(tokenOut) || isCoreAsset(chain, tokenOut)) {
    addTokenAmount(balances, tokenOut, amountOut);
  } else {
    addTokenAmount(balances, tokenIn, amountIn);
  }
};

// AchSponsoredExecutorV2 on Arc was paused on 2026-10-03; skip querying it on windows after 2026-10-04 UTC
// to avoid unnecessary RPC calls while preserving full historical backfill support.
const ARC_SPONSORED_V2_END_TS = 1_791_072_000; // 2026-10-04T00:00:00Z

const fetch = async (options: FetchOptions) => {
  const config = CHAIN_CONFIG[options.chain];
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const executorSet = new Set(config.executors.map((a) => a.toLowerCase()));
  const sponsoredSet = new Set(
    [...config.sponsored, ...(config.sponsoredLegacy ?? [])].map((a) => a.toLowerCase())
  );

  const queryLegacySponsored =
    Boolean(config.sponsoredLegacy?.length) && options.fromTimestamp < ARC_SPONSORED_V2_END_TS;

  const [executedLogs, sponsoredLogs, sponsoredLegacyLogs] = await Promise.all([
    options.getLogs({
      targets: config.executors,
      eventAbi: EXECUTED_EVENT,
    }),
    config.sponsored.length
      ? options.getLogs({
          targets: config.sponsored,
          eventAbi: SPONSORED_EXECUTED_EVENT,
        })
      : Promise.resolve([]),
    queryLegacySponsored
      ? options.getLogs({
          targets: config.sponsoredLegacy,
          eventAbi: SPONSORED_EXECUTED_LEGACY_EVENT,
        })
      : Promise.resolve([]),
  ]);

  for (const log of executedLogs) {
    const payer = String(log.payer).toLowerCase();
    const tokenIn = String(log.tokenIn);
    const tokenOut = String(log.tokenOut);
    const amountIn = BigInt(log.amountIn);
    const grossOut = BigInt(log.grossOut);
    const protocolFee = BigInt(log.protocolFee);
    const partnerRecipient = String(log.partnerRecipient).toLowerCase();
    const partnerFee = BigInt(log.partnerFee);

    addOneSidedVolume(dailyVolume, options.chain, tokenIn, amountIn, tokenOut, grossOut);

    if (protocolFee > 0n) {
      addTokenAmount(dailyFees, tokenOut, protocolFee, PROTOCOL_SWAP_FEES);
      addTokenAmount(dailyRevenue, tokenOut, protocolFee, PROTOCOL_SWAP_FEES);
      addTokenAmount(dailyProtocolRevenue, tokenOut, protocolFee, PROTOCOL_SWAP_FEES);
    }

    if (partnerFee > 0n) {
      if (TREASURY_RECIPIENTS.has(partnerRecipient)) {
        // Gasless swaps collect AchSwap's sponsorship fee to the treasury Safe via the partner slot when protocolFee is 0.
        const label = sponsoredSet.has(payer) ? GASLESS_SWAP_FEES : PROTOCOL_SWAP_FEES;
        addTokenAmount(dailyFees, tokenOut, partnerFee, label);
        addTokenAmount(dailyRevenue, tokenOut, partnerFee, label);
        addTokenAmount(dailyProtocolRevenue, tokenOut, partnerFee, label);
      } else {
        addTokenAmount(dailyFees, tokenOut, partnerFee, PARTNER_FEES);
        addTokenAmount(dailySupplySideRevenue, tokenOut, partnerFee, PARTNER_FEES);
      }
    }
  }

  for (const log of [...sponsoredLogs, ...sponsoredLegacyLogs]) {
    const target = String(log.target).toLowerCase();
    // Skip sponsored swaps whose target is an AchRouteExecutor: their volume and exact on-chain fee
    // were already emitted in the inner Executed event above (prevents double-counting).
    if (executorSet.has(target)) continue;

    const tokenIn = String(log.tokenIn);
    const tokenOut = String(log.tokenOut);
    const amountIn = BigInt(log.amountIn);
    const netOut = BigInt(log.netOut);

    addOneSidedVolume(dailyVolume, options.chain, tokenIn, amountIn, tokenOut, netOut);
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
    "Total swap volume settled through AchSwap's on-chain route executors (AchRouteExecutor V1/V2/V3 on Arc; AchRouteExecutorBase on Base) and gasless sponsored executors (AchSponsoredExecutor V2/V3/V4/V5 on Arc; AchSponsoredExecutorBaseV5 on Base), counted strictly once per swap using the input side (or output side when only the output is native gas token or a core asset). Sponsored swaps that route into AchRouteExecutor are deduplicated against the inner Executed event so they are never double-counted.",
  Fees:
    "On-chain aggregator fees emitted by AchSwap's route executors: historical protocol swap fees (25 bps from 2026-10-01, 12 bps from 2026-11-23, lowered to 0% / 0 bps on 2026-12-03 for regular & Developer API swaps; 0% on Base from launch), gasless sponsorship fees paid to the AchSwap treasury Safe (fixed or self-funding dynamic fee curve), and optional third-party Developer API partner fees (0-100 bps). Underlying DEX pool fees and external aggregator router fees are excluded.",
  Revenue:
    "Protocol swap fees (0% on regular swaps since 2026-12-03) and gasless sponsorship fees retained by the AchSwap treasury Safe.",
  ProtocolRevenue:
    "100% of AchSwap's protocol swap fees and gasless sponsorship fees accrue directly to the AchSwap treasury Safe.",
  SupplySideRevenue:
    "Optional third-party Developer API partner integrator fees (0-100 bps) paid directly to partner recipients on-chain.",
};

const breakdownMethodology = {
  Fees: {
    [PROTOCOL_SWAP_FEES]:
      "Protocol fee deducted from swap output by AchRouteExecutor (25 bps until 2026-11-23, 12 bps until 2026-12-03, 0% on regular swaps since).",
    [GASLESS_SWAP_FEES]:
      "Gasless swap sponsorship fee collected to the AchSwap treasury Safe on sponsored swaps executed through AchRouteExecutor (fixed or self-funding dynamic fee curve).",
    [PARTNER_FEES]:
      "Optional third-party integrator fee (0-100 bps) set by Developer API partners and paid out of swap output.",
  },
  Revenue: {
    [PROTOCOL_SWAP_FEES]:
      "Protocol swap fees retained by the AchSwap treasury Safe.",
    [GASLESS_SWAP_FEES]:
      "Gasless swap sponsorship fees retained by the AchSwap treasury Safe.",
  },
  ProtocolRevenue: {
    [PROTOCOL_SWAP_FEES]:
      "Protocol swap fees retained by the AchSwap treasury Safe.",
    [GASLESS_SWAP_FEES]:
      "Gasless swap sponsorship fees retained by the AchSwap treasury Safe.",
  },
  SupplySideRevenue: {
    [PARTNER_FEES]:
      "Integrator fees paid directly to third-party Developer API partner recipients.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  adapter: {
    [CHAIN.ARC]: {
      fetch,
      start: CHAIN_CONFIG[CHAIN.ARC].start,
    },
    [CHAIN.BASE]: {
      fetch,
      start: CHAIN_CONFIG[CHAIN.BASE].start,
    },
  },
  methodology,
  breakdownMethodology,
};

export default adapter;
