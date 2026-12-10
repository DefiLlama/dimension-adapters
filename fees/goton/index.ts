import ADDRESSES from "../../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";

// goton (https://goton.fun): token launchpad on Robinhood Chain, Arc and Elysium.
//
// Robinhood Chain: tokens start on a bonding curve (one BondingCurve contract per token, created by
// LaunchpadV2Factory). Each curve trade pays a 1% fee in ETH, all of it to the protocol, and each
// launch pays a 0.0005 ETH launch fee to the protocol. At 4.2 ETH the curve graduates through
// GotonV4Graduator into a locked Uniswap v4 pool (1% LP fee) that uses GotonV4Hook.
//
// Arc and Elysium: tokens launch straight into a locked Uniswap v4 pool (1% LP fee) through the
// chain's factory (GotonInPoolV4Factory), quoted in USDC on Arc and native HYPE on Elysium. No
// launch fee (launchFee() is 0 on both).
//
// On every chain the v4 LP fees (collected from the locked positions) and the optional per-token
// pool tax taken by the hook go to the token's GotonFeeSplitter, which sends protocolBps to the
// protocol and the rest to the token's side (creator, holders, buyback or liquidity, per token).
// protocolBps is 30% on Robinhood Chain (GotonV4Graduator.defaultSplit) and 20% on Arc and Elysium
// (factory.protocolFeeBps()).
//
// Events read:
//   BondingCurve       Trade(feeEth)            curve fee per trade, ETH
//   LaunchpadV2Factory TokenLaunchedV2          launches x launch fee, and the curve list
//   GotonV4Graduator   FeesCollected(ethFees)   LP fees swept from graduated pools, ETH
//   in-pool factory    LpFeesCollected(quoteFees) LP fees swept from Arc and Elysium pools
//   GotonV4Hook        TaxCollected(amount)     pool tax, accrued per swap, in the pool's quote
// LP fees are counted when they are collected, as the contracts emit no per-swap LP fee event.
// Token-side LP fees are burned by the contracts and are not counted. Volume is not reported here:
// the pools are Uniswap v4 pools, already counted by the Uniswap v4 adapters.

const BPS = 10_000n;
const RH_LAUNCH_FEE = 500000000000000n; // LaunchpadV2Factory.launchFee(), 0.0005 ETH

type ChainConfig = {
  hook: string;
  quote: "native" | string;
  protocolBps: bigint;
  start: string;
  // Robinhood Chain only
  curveFactory?: string;
  curveFactoryFromBlock?: number;
  graduator?: string;
  // Arc and Elysium only
  inPoolFactory?: string;
};

const config: Record<string, ChainConfig> = {
  [CHAIN.ROBINHOOD]: {
    // GotonV4Hook, verified: https://robinhoodchain.blockscout.com/address/0x02c618481f48159AA40C7D081B387056D0df20CC
    hook: "0x02c618481f48159AA40C7D081B387056D0df20CC",
    quote: "native",
    protocolBps: 3_000n,
    start: "2026-12-08",
    // LaunchpadV2Factory: https://robinhoodchain.blockscout.com/address/0xc705CD4A255c6e59446Ae649F8786d8E94b4bA64
    curveFactory: "0xc705CD4A255c6e59446Ae649F8786d8E94b4bA64",
    curveFactoryFromBlock: 132479626, // first LaunchpadV2Factory event (2026-12-07); first launch is at 132889384
    // GotonV4Graduator: https://robinhoodchain.blockscout.com/address/0xA7d15A5Cd49a4a9764Ef23193c54f2e9479eE377
    graduator: "0xA7d15A5Cd49a4a9764Ef23193c54f2e9479eE377",
  },
  [CHAIN.ARC]: {
    // GotonV4Hook, verified: https://explorer.arc.io/address/0x02c618481f48159AA40C7D081B387056D0df20CC
    hook: "0x02c618481f48159AA40C7D081B387056D0df20CC",
    quote: ADDRESSES.arc.USDC,
    protocolBps: 2_000n,
    start: "2026-12-08",
    // LaunchpadV2FactoryArc: https://explorer.arc.io/address/0x73487Dc20dbD4086e3a679f98634BaA6B273C4b0
    inPoolFactory: "0x73487Dc20dbD4086e3a679f98634BaA6B273C4b0",
  },
  [CHAIN.ELYSIUM]: {
    // GotonV4Hook, verified: https://elysium.kinetiq.xyz/explorer/address/0x0bEEbD2FF17C13943cB33a0249F7ae357786e0Cc
    hook: "0x0bEEbD2FF17C13943cB33a0249F7ae357786e0Cc",
    quote: "native",
    protocolBps: 2_000n,
    start: "2026-12-08",
    // LaunchpadV2FactoryElysium: https://elysium.kinetiq.xyz/explorer/address/0xf08b4B11568d4ca962e8C71A1B28d6051b405E51
    inPoolFactory: "0xf08b4B11568d4ca962e8C71A1B28d6051b405E51",
  },
};

const TOKEN_LAUNCHED_V2 =
  "event TokenLaunchedV2(address indexed token, address indexed curve, address indexed creator, string name, string symbol, uint256 initialBuy)";
const CURVE_TRADE =
  "event Trade(address indexed trader, bool indexed isBuy, uint256 ethAmount, uint256 tokenAmount, uint256 feeEth)";
const GRADUATOR_FEES_COLLECTED =
  "event FeesCollected(address indexed token, uint256 ethFees, uint256 tokenFeesBurned)";
const LP_FEES_COLLECTED =
  "event LpFeesCollected(address indexed token, uint256 quoteFees, uint256 tokenFeesBurned)";
const TAX_COLLECTED = "event TaxCollected(bytes32 indexed poolId, bool isBuy, uint256 amount)";

const LABEL = {
  launch: "Token Launch Fees",
  curve: "Bonding Curve Trading Fees",
  lp: METRIC.LP_FEES,
  tax: "Pool Tax",
  lpProtocol: "LP Fees to Protocol",
  taxProtocol: "Pool Tax to Protocol",
  lpTokenSide: "LP Fees to Creators and Holders",
  taxTokenSide: "Pool Tax to Creators and Holders",
};

const fetch = async (options: FetchOptions) => {
  const cfg = config[options.chain];
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const add = (balances: any, amount: bigint, label: string) => {
    if (amount === 0n) return;
    if (cfg.quote === "native") balances.addGasToken(amount, label);
    else balances.add(cfg.quote, amount, label);
  };

  // Splits a fee that goes through a GotonFeeSplitter.
  const addSplit = (amount: bigint, feeLabel: string, protocolLabel: string, tokenSideLabel: string) => {
    const protocol = (amount * cfg.protocolBps) / BPS;
    add(dailyFees, amount, feeLabel);
    add(dailyRevenue, protocol, protocolLabel);
    add(dailySupplySideRevenue, amount - protocol, tokenSideLabel);
  };

  // Pool tax, accrued on each swap through the hook.
  const taxLogs = await options.getLogs({ target: cfg.hook, eventAbi: TAX_COLLECTED });
  for (const log of taxLogs) addSplit(BigInt(log.amount), LABEL.tax, LABEL.taxProtocol, LABEL.taxTokenSide);

  if (cfg.curveFactory) {
    const [launchesToday, allLaunches, lpLogs] = await Promise.all([
      options.getLogs({ target: cfg.curveFactory, eventAbi: TOKEN_LAUNCHED_V2 }),
      options.getLogs({
        target: cfg.curveFactory,
        eventAbi: TOKEN_LAUNCHED_V2,
        fromBlock: cfg.curveFactoryFromBlock,
        cacheInCloud: true,
      }),
      options.getLogs({ target: cfg.graduator!, eventAbi: GRADUATOR_FEES_COLLECTED }),
    ]);

    // Launch fee, paid to the protocol inside the launch transaction (no event of its own).
    const launchFees = BigInt(launchesToday.length) * RH_LAUNCH_FEE;
    add(dailyFees, launchFees, LABEL.launch);
    add(dailyRevenue, launchFees, LABEL.launch);

    // Bonding curve fees, all to the protocol.
    const curves = allLaunches.map((log: any) => log.curve);
    if (curves.length) {
      const tradeLogs = await options.getLogs({ targets: curves, eventAbi: CURVE_TRADE, flatten: true });
      for (const log of tradeLogs) {
        add(dailyFees, BigInt(log.feeEth), LABEL.curve);
        add(dailyRevenue, BigInt(log.feeEth), LABEL.curve);
      }
    }

    for (const log of lpLogs) addSplit(BigInt(log.ethFees), LABEL.lp, LABEL.lpProtocol, LABEL.lpTokenSide);
  }

  if (cfg.inPoolFactory) {
    const lpLogs = await options.getLogs({ target: cfg.inPoolFactory, eventAbi: LP_FEES_COLLECTED });
    for (const log of lpLogs) addSplit(BigInt(log.quoteFees), LABEL.lp, LABEL.lpProtocol, LABEL.lpTokenSide);
  }

  return {
    dailyFees,
    dailyUserFees: dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  };
};

const methodology = {
  Fees: "Robinhood Chain: the 0.0005 ETH launch fee, the 1% bonding curve trading fee, and after graduation the quote-side (ETH) part of the 1% Uniswap v4 LP fee. Arc and Elysium: the quote-side (USDC or HYPE) part of the 1% Uniswap v4 LP fee. Token-side LP fees are burned and not counted. On every chain, the optional pool tax a creator sets at launch (0 to 10%).",
  UserFees: "Paid by traders and token creators: the 0.0005 ETH launch fee and the 1% bonding curve trading fee on Robinhood Chain, the quote-side (ETH, USDC or HYPE) part of the 1% Uniswap v4 LP fee on goton pools on all three chains (token-side LP fees are burned and not counted), and the optional pool tax (0 to 10%).",
  Revenue: "The launch fee and the bonding curve fee in full, plus the protocol share of the quote-side LP fees and of the pool tax: 30% on Robinhood Chain, 20% on Arc and Elysium.",
  ProtocolRevenue: "Sent to the goton treasury: the full 0.0005 ETH launch fee and 1% bonding curve fee on Robinhood Chain, plus 30% (Robinhood Chain) or 20% (Arc, Elysium) of the quote-side Uniswap v4 LP fees and of the pool tax.",
  SupplySideRevenue: "The rest of the quote-side LP fees and of the pool tax: 70% on Robinhood Chain, 80% on Arc and Elysium, paid to each token's creator, holders, buyback or liquidity as the token's split sets.",
};

const breakdownMethodology = {
  Fees: {
    [LABEL.launch]: "0.0005 ETH paid per token launch on Robinhood Chain.",
    [LABEL.curve]: "1% of each bonding curve trade on Robinhood Chain, in ETH.",
    [LABEL.lp]: "1% Uniswap v4 LP fee on goton pools, quote side, counted when collected from the locked positions.",
    [LABEL.tax]: "Optional per-token buy and sell tax (0 to 10%) taken by GotonV4Hook in the pool's quote currency.",
  },
  UserFees: {
    [LABEL.launch]: "0.0005 ETH paid by the creator per token launch on Robinhood Chain.",
    [LABEL.curve]: "1% of each bonding curve trade on Robinhood Chain, paid by the trader in ETH.",
    [LABEL.lp]: "Quote-side part of the 1% Uniswap v4 LP fee paid by traders on goton pools; token-side LP fees are burned and not counted.",
    [LABEL.tax]: "Optional per-token buy and sell tax (0 to 10%) paid by traders in the pool's quote currency.",
  },
  Revenue: {
    [LABEL.launch]: "The full launch fee.",
    [LABEL.curve]: "The full bonding curve fee.",
    [LABEL.lpProtocol]: "30% (Robinhood Chain) or 20% (Arc, Elysium) of LP fees.",
    [LABEL.taxProtocol]: "30% (Robinhood Chain) or 20% (Arc, Elysium) of pool tax.",
  },
  ProtocolRevenue: {
    [LABEL.launch]: "The full launch fee.",
    [LABEL.curve]: "The full bonding curve fee.",
    [LABEL.lpProtocol]: "30% (Robinhood Chain) or 20% (Arc, Elysium) of LP fees.",
    [LABEL.taxProtocol]: "30% (Robinhood Chain) or 20% (Arc, Elysium) of pool tax.",
  },
  SupplySideRevenue: {
    [LABEL.lpTokenSide]: "70% (Robinhood Chain) or 80% (Arc, Elysium) of LP fees, to the token's creator, holders, buyback or liquidity.",
    [LABEL.taxTokenSide]: "70% (Robinhood Chain) or 80% (Arc, Elysium) of pool tax, to the token's creator, holders, buyback or liquidity.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: config,
  methodology,
  breakdownMethodology,
  doublecounted: true, // the LP fees are also counted by the Uniswap v4 adapter
};

export default adapter;
