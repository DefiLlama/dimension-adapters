import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// https://flip.wf - token launchpad. Not related to the "flip" adapter in fees/flip.
// Source: https://github.com/flipwf (verified on Etherscan, BscScan and BaseScan)

const TRADE_EVENT = "event Trade(address indexed token, address indexed trader, address indexed referrer, bool isBuy, uint256 quoteAmount, uint256 baseAmount, uint256 feePaid, uint256 snipeTaxPaid, uint128 vQuote, uint128 vBase, uint128 realQuote)";
const LAUNCH_FEE_EVENT = "event LaunchFeePaid(address indexed token, address indexed creator, uint256 amount)";
const POOL_TRADE_EVENT = "event PoolTrade(address indexed token, address indexed trader, bool isBuy, uint256 quoteAmount, uint256 tokenAmount, uint256 fee)";
const CREATOR_CREDIT_EVENT = "event CreatorFeeCredited(address indexed token, address indexed creator, uint256 amount)";
const GRADUATED_EVENT = "event Graduated(address indexed token, address indexed pair, uint256 quoteSeeded, uint256 tokensSeeded, uint256 lpBurned)";
const POT_EVENT = "event PotAddedToLiquidity(address indexed token, uint256 amount)";
const CURVES_ABI = "function curves(address) view returns (uint128 vQuote, uint128 vBase, uint128 realBase, uint128 realQuote, address creator, uint64 launchTime, bool graduated, bool feeEdited, uint16 creatorFeeBps, uint256 targetRaise)";

// Curve trades pay the protocol 0.8% (params.protocolFeeBps, no setter) plus a creator fee that is
// stored per token (0.2% by default). The Trade event has the sum, so it is split with the token's rate.
const PROTOCOL_FEE_BPS = 80;
// 1.5% of the raise is kept when a curve completes (params.migrationFeeBps), the other 98.5% seeds the pool.
const GRADUATION_FEE = 0.015;

const LABELS = {
  CURVE_FEES: "Bonding Curve Fees",
  OPENING_TAX: "Opening Tax",
  LAUNCH_FEES: "Launch Fees",
  GRADUATION_FEES: "Graduation Fees",
  ROUTER_FEES: "Pool Router Fees",
  PROTOCOL: "Fees To Protocol",
  CREATORS: "Fees To Creators",
  RESERVE: "Opening Tax To Token Reserve",
};

// Every launchpad version keeps its own curves: V1 and V2 are closed for launches, V3 is live.
const chainConfig: Record<string, { launchpads: string[]; router: string; start: string }> = {
  [CHAIN.ETHEREUM]: {
    launchpads: ["0x8fE800A9db078854A8f13F91823a94b86A7EEd23", "0xDB898125Ec9Dc1ca334a261A7Dc084ed4Cf571E7", "0x516ce12C77D41779DC4AF89a22180EBFf2902a8D"],
    router: "0x6E11AD296ff9FED050b10E325cD0650302cB32c1",
    start: "2026-12-17",
  },
  [CHAIN.BSC]: {
    launchpads: ["0x8fE800A9db078854A8f13F91823a94b86A7EEd23", "0x88214e0017fD69a4852916a7abfE102B72AE5687", "0xF59554CCF0c1B9e8279E6a2024389Dd42922F748"],
    router: "0x6B893A2e5732B15a50E8Ed13419e7b2837A167c8",
    start: "2026-12-25",
  },
  [CHAIN.BASE]: {
    launchpads: ["0x8fE800A9db078854A8f13F91823a94b86A7EEd23", "0x270cB9dbcF70A1815369D6AD9e5920bac2E7d5CC", "0x5188aAE9B087c627af22CC20AD0ddB4F9ad90851"],
    router: "0x7e302e3ee16f77e8BE6EBC7b890B9130fcaF905a",
    start: "2026-12-26",
  },
};

const fetch = async (options: FetchOptions) => {
  const { launchpads, router } = chainConfig[options.chain];
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const tradesByPad: any[][] = await options.getLogs({ targets: launchpads, eventAbi: TRADE_EVENT, flatten: false });
  const trades = tradesByPad.flatMap((logs, i) => logs.map((log) => ({ log, pad: launchpads[i] })));

  const curveKeys = [...new Set(trades.map(({ log, pad }) => `${pad}|${log.token}`))];
  const curves = await options.api.multiCall({
    abi: CURVES_ABI,
    calls: curveKeys.map((key) => { const [target, token] = key.split("|"); return { target, params: [token] }; }),
  });
  const creatorBps: Record<string, bigint> = {};
  curveKeys.forEach((key, i) => { creatorBps[key] = BigInt(curves[i].creatorFeeBps); });

  trades.forEach(({ log, pad }) => {
    const fee = BigInt(log.feePaid);
    const tax = BigInt(log.snipeTaxPaid);
    const quote = BigInt(log.quoteAmount);
    // quoteAmount is after fee and tax on a buy, and before the fee on a sell
    dailyVolume.addGasToken(log.isBuy ? quote + fee + tax : quote);

    const bps = creatorBps[`${pad}|${log.token}`];
    const toCreator = (fee * bps) / (bps + BigInt(PROTOCOL_FEE_BPS));
    dailyFees.addGasToken(fee, LABELS.CURVE_FEES);
    dailyFees.addGasToken(tax, LABELS.OPENING_TAX);
    dailyRevenue.addGasToken(fee - toCreator, LABELS.PROTOCOL);
    dailySupplySideRevenue.addGasToken(toCreator, LABELS.CREATORS);
    dailySupplySideRevenue.addGasToken(tax, LABELS.RESERVE);
  });

  const launchFees = await options.getLogs({ targets: launchpads, eventAbi: LAUNCH_FEE_EVENT });
  launchFees.forEach((log: any) => {
    dailyFees.addGasToken(log.amount, LABELS.LAUNCH_FEES);
    dailyRevenue.addGasToken(log.amount, LABELS.LAUNCH_FEES);
  });

  const graduated = await options.getLogs({ targets: launchpads, eventAbi: GRADUATED_EVENT });
  const pots = await options.getLogs({ targets: launchpads, eventAbi: POT_EVENT });
  // A creator can add their fees to the pool: that part was never charged the graduation fee.
  const potOf: Record<string, number> = {};
  pots.forEach((log: any) => { potOf[log.token] = Number(log.amount); });
  graduated.forEach((log: any) => {
    const fee = ((Number(log.quoteSeeded) - (potOf[log.token] ?? 0)) * GRADUATION_FEE) / (1 - GRADUATION_FEE);
    dailyFees.addGasToken(fee, LABELS.GRADUATION_FEES);
    dailyRevenue.addGasToken(fee, LABELS.GRADUATION_FEES);
  });

  // Trades routed to Uniswap V2 and PancakeSwap V2 pools: only the extra site fee is counted.
  // The volume belongs to those DEXs and is not added here.
  const poolTrades = await options.getLogs({ target: router, eventAbi: POOL_TRADE_EVENT });
  const creatorCredits = await options.getLogs({ target: router, eventAbi: CREATOR_CREDIT_EVENT });
  poolTrades.forEach((log: any) => {
    dailyFees.addGasToken(log.fee, LABELS.ROUTER_FEES);
    dailyRevenue.addGasToken(log.fee, LABELS.PROTOCOL);
  });
  creatorCredits.forEach((log: any) => {
    dailyRevenue.addGasToken(-BigInt(log.amount), LABELS.PROTOCOL);
    dailySupplySideRevenue.addGasToken(log.amount, LABELS.CREATORS);
  });

  return { dailyVolume, dailyFees, dailyUserFees: dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue, dailySupplySideRevenue };
};

const methodology = {
  Volume: "Buys and sells on the FLIP.WF bonding curves. Trades in Uniswap V2 and PancakeSwap V2 pools are not counted, because those DEXs already report them.",
  Fees: "Bonding curve trading fees, the opening tax on buys in the first minutes of a launch, launch fees, the 1.5% kept when a curve completes, and the site fee on pool trades routed through FLIP.WF.",
  UserFees: "All fees are paid by the people who launch and trade.",
  Revenue: "The protocol's part of curve and router fees, plus launch and graduation fees. An approved referrer can receive up to 25% of the protocol's part of a curve fee; that is not deducted.",
  ProtocolRevenue: "All revenue goes to the protocol.",
  SupplySideRevenue: "The creators' part of the trading fees, and the opening tax, which stays in the token's own reserve and ends up in its burned liquidity.",
};

const breakdownMethodology = {
  Fees: {
    [LABELS.CURVE_FEES]: "Protocol fee (0.8%) and creator fee (0.2% by default) on every curve trade.",
    [LABELS.OPENING_TAX]: "Extra tax on buys at the start of a launch, falling to zero within minutes.",
    [LABELS.LAUNCH_FEES]: "Fee for creating a token, when one is set.",
    [LABELS.GRADUATION_FEES]: "1.5% of the amount raised, kept when a curve completes and moves to a pool.",
    [LABELS.ROUTER_FEES]: "Site fee on Uniswap V2 and PancakeSwap V2 trades made through the FLIP.WF router.",
  },
  UserFees: {
    [LABELS.CURVE_FEES]: "Protocol fee (0.8%) and creator fee (0.2% by default) on every curve trade.",
    [LABELS.OPENING_TAX]: "Extra tax on buys at the start of a launch, falling to zero within minutes.",
    [LABELS.LAUNCH_FEES]: "Fee for creating a token, when one is set.",
    [LABELS.GRADUATION_FEES]: "1.5% of the amount raised, kept when a curve completes and moves to a pool.",
    [LABELS.ROUTER_FEES]: "Site fee on Uniswap V2 and PancakeSwap V2 trades made through the FLIP.WF router.",
  },
  Revenue: {
    [LABELS.PROTOCOL]: "The protocol's part of curve and router fees.",
    [LABELS.LAUNCH_FEES]: "Launch fees go to the protocol.",
    [LABELS.GRADUATION_FEES]: "1.5% of the amount raised goes to the protocol.",
  },
  ProtocolRevenue: {
    [LABELS.PROTOCOL]: "The protocol's part of curve and router fees.",
    [LABELS.LAUNCH_FEES]: "Launch fees go to the protocol.",
    [LABELS.GRADUATION_FEES]: "1.5% of the amount raised goes to the protocol.",
  },
  SupplySideRevenue: {
    [LABELS.CREATORS]: "The token creator's part of curve and router fees.",
    [LABELS.RESERVE]: "The opening tax is added to the token's own reserve, not paid to the protocol.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  methodology,
  breakdownMethodology,
};

export default adapter;
