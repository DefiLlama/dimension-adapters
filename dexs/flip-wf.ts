import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";

// Contracts: https://github.com/flipwf/flip-contracts
const LAUNCHPADS = [
  "0x8fE800A9db078854A8f13F91823a94b86A7EEd23", // V1
  "0xDB898125Ec9Dc1ca334a261A7Dc084ed4Cf571E7", // V2
  "0x516ce12C77D41779DC4AF89a22180EBFf2902a8D", // V3
];
const POOL_ROUTER = "0x6E11AD296ff9FED050b10E325cD0650302cB32c1";
const POOL_LAUNCHER = "0xDDD86f7D57218b13935E95841Aa87a4eb437537A";

// Fee recipient of the launchpads and the pool launcher since 2026-12-19, sets aside shareBps for FLP buybacks
const BUYBACK_VAULT = "0x6B893A2e5732B15a50E8Ed13419e7b2837A167c8";
const BUYBACK_START = 1797724800; // 2026-12-20

// Fixed at deployment, see params() on each launchpad
const PROTOCOL_FEE_BPS = 80n;
const GRADUATION_FEE_BPS = 150n;
const BPS = 10_000n;

const TRADE_EVENT = "event Trade(address indexed token, address indexed trader, address indexed referrer, bool isBuy, uint256 quoteAmount, uint256 baseAmount, uint256 feePaid, uint256 snipeTaxPaid, uint128 vQuote, uint128 vBase, uint128 realQuote)";
const LAUNCH_FEE_EVENT = "event LaunchFeePaid(address indexed token, address indexed creator, uint256 amount)";
const GRADUATED_EVENT = "event Graduated(address indexed token, address indexed pair, uint256 quoteSeeded, uint256 tokensSeeded, uint256 lpBurned)";
const POOL_TRADE_EVENT = "event PoolTrade(address indexed token, address indexed trader, bool isBuy, uint256 quoteAmount, uint256 tokenAmount, uint256 fee)";
const CREATOR_CREDIT_EVENT = "event CreatorFeeCredited(address indexed token, address indexed creator, uint256 amount)";
const TAX_DISTRIBUTED_EVENT = "event TaxDistributed(address indexed token, uint256 tokens, uint256 ethOut, uint256 toCreator, uint256 toPlatform)";

const LABELS = {
  CURVE_FEES: "Bonding Curve Fees",
  OPENING_TAX: "Opening Tax",
  LAUNCH_FEES: "Launch Fees",
  GRADUATION_FEES: "Graduation Fees",
  POOL_TRADE_FEES: "Pool Trade Fees",
  TOKEN_TAX: "Token Tax",
  TREASURY: "Fees To Treasury",
  RESERVE: "Opening Tax To Token Reserve",
};

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const buybackBps = options.startTimestamp >= BUYBACK_START
    ? BigInt(await options.api.call({ target: BUYBACK_VAULT, abi: "uint16:shareBps" }))
    : 0n;

  const addVaultRevenue = (amount: bigint) => {
    const toBuybacks = (amount * buybackBps) / BPS;
    dailyHoldersRevenue.addGasToken(toBuybacks, METRIC.TOKEN_BUY_BACK);
    dailyProtocolRevenue.addGasToken(amount - toBuybacks, LABELS.TREASURY);
  };

  const trades = await options.getLogs({ targets: LAUNCHPADS, eventAbi: TRADE_EVENT });
  trades.forEach((log: any) => {
    const fee = BigInt(log.feePaid);
    const openingTax = BigInt(log.snipeTaxPaid);
    // quoteAmount is net of fee and tax on buys, gross on sells
    const tradeSize = BigInt(log.quoteAmount) + (log.isBuy ? fee + openingTax : 0n);
    const protocolFee = (tradeSize * PROTOCOL_FEE_BPS) / BPS;

    dailyVolume.addGasToken(tradeSize);
    dailyFees.addGasToken(fee, LABELS.CURVE_FEES);
    dailyFees.addGasToken(openingTax, LABELS.OPENING_TAX);
    addVaultRevenue(protocolFee);
    dailySupplySideRevenue.addGasToken(fee - protocolFee, METRIC.CREATOR_FEES);
    dailySupplySideRevenue.addGasToken(openingTax, LABELS.RESERVE);
  });

  const launchFees = await options.getLogs({ targets: LAUNCHPADS, eventAbi: LAUNCH_FEE_EVENT });
  launchFees.forEach((log: any) => {
    dailyFees.addGasToken(log.amount, LABELS.LAUNCH_FEES);
    addVaultRevenue(BigInt(log.amount));
  });

  const graduations = await options.getLogs({ targets: LAUNCHPADS, eventAbi: GRADUATED_EVENT });
  graduations.forEach((log: any) => {
    // quoteSeeded is the raise after the graduation fee
    const graduationFee = (BigInt(log.quoteSeeded) * GRADUATION_FEE_BPS) / (BPS - GRADUATION_FEE_BPS);
    dailyFees.addGasToken(graduationFee, LABELS.GRADUATION_FEES);
    addVaultRevenue(graduationFee);
  });

  const launcherTrades = await options.getLogs({ target: POOL_LAUNCHER, eventAbi: POOL_TRADE_EVENT });
  launcherTrades.forEach((log: any) => {
    dailyFees.addGasToken(log.fee, LABELS.POOL_TRADE_FEES);
    addVaultRevenue(BigInt(log.fee));
  });

  const tokenTaxes = await options.getLogs({ target: POOL_LAUNCHER, eventAbi: TAX_DISTRIBUTED_EVENT });
  tokenTaxes.forEach((log: any) => {
    dailyFees.addGasToken(log.ethOut, LABELS.TOKEN_TAX);
    addVaultRevenue(BigInt(log.toPlatform));
    dailySupplySideRevenue.addGasToken(log.toCreator, METRIC.CREATOR_FEES);
  });

  const routerTrades = await options.getLogs({ target: POOL_ROUTER, eventAbi: POOL_TRADE_EVENT });
  routerTrades.forEach((log: any) => {
    dailyFees.addGasToken(log.fee, LABELS.POOL_TRADE_FEES);
    dailyProtocolRevenue.addGasToken(log.fee, LABELS.TREASURY);
  });

  const creatorCredits = await options.getLogs({ target: POOL_ROUTER, eventAbi: CREATOR_CREDIT_EVENT });
  creatorCredits.forEach((log: any) => {
    dailyProtocolRevenue.addGasToken(-BigInt(log.amount), LABELS.TREASURY);
    dailySupplySideRevenue.addGasToken(log.amount, METRIC.CREATOR_FEES);
  });

  const dailyRevenue = dailyProtocolRevenue.clone();
  dailyRevenue.add(dailyHoldersRevenue);

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailyProtocolRevenue,
    dailyHoldersRevenue,
    dailySupplySideRevenue,
  };
};

const methodology = {
  Volume: "Buys and sells on FLIP.WF bonding curves. Excludes trades in Uniswap V2 pools, which Uniswap already reports.",
  Fees: "Fees paid by traders and token creators: the bonding curve trading fee, the opening tax on early buys, launch fees, the 1.5% graduation fee, the site fee on Uniswap V2 trades made through FLIP.WF, and the trading tax on tokens launched with one.",
  UserFees: "Fees paid by traders and token creators: the bonding curve trading fee, the opening tax on early buys, launch fees, the 1.5% graduation fee, the site fee on Uniswap V2 trades made through FLIP.WF, and the trading tax on tokens launched with one.",
  Revenue: "The protocol's 0.8% of each bonding curve trade, launch and graduation fees, and its share of site fees and token taxes.",
  ProtocolRevenue: "Revenue sent to the treasury, after the share set aside for FLP buybacks.",
  HoldersRevenue: "Share of launchpad and pool launcher revenue (25% as of December 2026) set aside to buy back FLP, which is burned or added to burned liquidity.",
  SupplySideRevenue: "Trading fees and token taxes paid to token creators, and the opening tax, which stays in the token's own reserve.",
};

const feesBreakdown = {
  [LABELS.CURVE_FEES]: "Fee on every bonding curve trade: 0.8% to the protocol plus a creator fee, 0.2% by default.",
  [LABELS.OPENING_TAX]: "Extra tax on buys in the first minutes after a launch, starting at 10% and falling to zero.",
  [LABELS.LAUNCH_FEES]: "Flat fee paid by creators to launch a token on a bonding curve, when one is set.",
  [LABELS.GRADUATION_FEES]: "1.5% of the ETH raised, charged when a bonding curve completes and moves to Uniswap V2.",
  [LABELS.POOL_TRADE_FEES]: "Site fee (0.5% as of December 2026) on Uniswap V2 trades made through FLIP.WF.",
  [LABELS.TOKEN_TAX]: "Tax on buys and sells of tokens launched straight into a pool with a tax set.",
};

const treasuryBreakdown = "Curve, launch, graduation and site fees and token taxes kept by the protocol, after creators are paid and the buyback share is set aside.";
const buybackBreakdown = "Share of launchpad and pool launcher revenue set aside to buy back FLP.";

const breakdownMethodology = {
  Fees: feesBreakdown,
  UserFees: feesBreakdown,
  Revenue: {
    [LABELS.TREASURY]: treasuryBreakdown,
    [METRIC.TOKEN_BUY_BACK]: buybackBreakdown,
  },
  ProtocolRevenue: {
    [LABELS.TREASURY]: treasuryBreakdown,
  },
  HoldersRevenue: {
    [METRIC.TOKEN_BUY_BACK]: buybackBreakdown,
  },
  SupplySideRevenue: {
    [METRIC.CREATOR_FEES]: "Token creators' share of bonding curve fees, site fees and token taxes.",
    [LABELS.RESERVE]: "Opening tax kept in the token's own reserve, which ends up in its burned liquidity.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ETHEREUM],
  start: "2026-12-17",
  methodology,
  breakdownMethodology,
};

export default adapter;
