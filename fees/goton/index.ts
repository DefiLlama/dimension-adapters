import ADDRESSES from "../../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";

// Contracts verified on Sourcify (Robinhood Chain, 4663)
const LAUNCHPAD_FACTORY = "0xc705CD4A255c6e59446Ae649F8786d8E94b4bA64";
const LAUNCHPAD_FACTORY_DEPLOY_BLOCK = 132478813;
const GRADUATOR = "0xA7d15A5Cd49a4a9764Ef23193c54f2e9479eE377";
const HOOK = "0x02c618481f48159AA40C7D081B387056D0df20CC";

// Tokens launch straight into a locked Uniswap v4 pool through an in-pool factory (no bonding
// curve). LP fees (quote side) and the pool tax go through each token's fee splitter, which sends
// the factory's protocolFeeBps() to the protocol. A redeployed factory comes with its own hook, and
// earlier tokens keep trading on the hook they launched with, so every stack stays listed.
// Addresses and deployment blocks: https://docs.goton.fun/integration/indexers (verified on Sourcify)
type Stack = {
  factory: string;
  hook: string;
  deployed: number; // timestamp of the factory's deployment block; its views revert before it
};
const SHARED_FACTORY = "0x7775B09cea9Fb358Ce295df4CeB83b5c6D45d636"; // same address on every chain
const IN_POOL: Record<string, Stack[]> = {
  [CHAIN.ROBINHOOD]: [
    { factory: SHARED_FACTORY, hook: "0x2B79EA741E05F5B0D9bf5ecdda50E4Fa7eB460cC", deployed: Date.UTC(2026, 11, 28, 8, 56, 54) / 1000 },
  ],
  [CHAIN.ARC]: [
    { factory: "0x73487Dc20dbD4086e3a679f98634BaA6B273C4b0", hook: "0x02c618481f48159AA40C7D081B387056D0df20CC", deployed: Date.UTC(2026, 11, 7, 18, 41, 59) / 1000 },
    { factory: SHARED_FACTORY, hook: "0xFEda5C5d09da09b2E64d82060e3c0A749E40e0cc", deployed: Date.UTC(2026, 11, 28, 8, 57, 17) / 1000 },
  ],
  [CHAIN.ELYSIUM]: [
    { factory: "0xf08b4B11568d4ca962e8C71A1B28d6051b405E51", hook: "0x0bEEbD2FF17C13943cB33a0249F7ae357786e0Cc", deployed: Date.UTC(2026, 11, 7, 18, 45, 28) / 1000 },
    { factory: SHARED_FACTORY, hook: "0x48A37bb30b2862048f62ac9e48392ea5986FA0cc", deployed: Date.UTC(2026, 11, 28, 8, 57, 52) / 1000 },
  ],
  [CHAIN.INK]: [
    { factory: "0x0f1E83F30f69e11ffF5827813B66a0168d8B3fEf", hook: "0xcb09e7188198b1419e3d2d3875EDa833D133A0cC", deployed: Date.UTC(2026, 11, 25, 23, 37, 41) / 1000 },
    { factory: "0x530905DEeF3e99A8fA3F9290454550adEf70Cf88", hook: "0xa4Cc43fD5238a0894D7682fb31BCBdA1954b60Cc", deployed: Date.UTC(2026, 11, 26, 13, 6, 25) / 1000 },
    { factory: "0xCc28C92BA4Eaf9968d46B091934799aF158ab8e4", hook: "0x994448854f92Daf6346a7E1C9102F3357c9460cC", deployed: Date.UTC(2026, 11, 26, 15, 3, 7) / 1000 },
    { factory: SHARED_FACTORY, hook: "0x89536640f17fA14A50e4cDba968d7c0C985C20cc", deployed: Date.UTC(2026, 11, 28, 6, 9, 55) / 1000 },
  ],
};
// Pools are quoted in the native token, except on Arc: the 6-decimal USDC ERC-20.
const POOL_QUOTE: Record<string, string> = { [CHAIN.ARC]: ADDRESSES.arc.USDC };

const TOKEN_LAUNCHED_V4 =
  "event TokenLaunchedV4(address indexed token, bytes32 indexed poolId, address indexed creator, address splitter, string name, string symbol, uint256 prebuy, uint256 creatorTokens)";
const IN_POOL_LP_FEES_COLLECTED =
  "event LpFeesCollected(address indexed token, uint256 quoteFees, uint256 tokenFeesBurned)";

const TOKEN_LAUNCHED_V2 =
  "event TokenLaunchedV2(address indexed token, address indexed curve, address indexed creator, string name, string symbol, uint256 initialBuy)";
const CURVE_TRADE =
  "event Trade(address indexed trader, bool indexed isBuy, uint256 ethAmount, uint256 tokenAmount, uint256 feeEth)";
const LP_FEES_COLLECTED = "event FeesCollected(address indexed token, uint256 ethFees, uint256 tokenFeesBurned)";
const TAX_COLLECTED = "event TaxCollected(bytes32 indexed poolId, bool isBuy, uint256 amount)";
const DEFAULT_SPLIT_ABI =
  "function defaultSplit() view returns (uint16 protocolBps, uint16 holdersBps, uint16 burnBps, uint16 creatorBps, uint16 liquidityBps)";

const LABEL = {
  launch: "Token Launch Fees",
  curve: "Bonding Curve Trading Fees",
  lp: METRIC.LP_FEES,
  tax: "Pool Tax",
  launchToProtocol: "Token Launch Fees To Protocol",
  curveToProtocol: "Bonding Curve Fees To Protocol",
  lpToProtocol: "LP Fees To Protocol",
  taxToProtocol: "Pool Tax To Protocol",
  lpToTokenSide: "LP Fees To Creators And Holders",
  taxToTokenSide: "Pool Tax To Creators And Holders",
};

type FeeBalances = Record<"dailyFees" | "dailyRevenue" | "dailySupplySideRevenue", ReturnType<FetchOptions["createBalances"]>>;

const addBondingCurveFees = async (options: FetchOptions, balances: FeeBalances) => {
  const { dailyFees, dailyRevenue, dailySupplySideRevenue } = balances;

  const launches = await options.getLogs({ target: LAUNCHPAD_FACTORY, eventAbi: TOKEN_LAUNCHED_V2 });
  const allLaunches = await options.getLogs({
    target: LAUNCHPAD_FACTORY,
    eventAbi: TOKEN_LAUNCHED_V2,
    fromBlock: LAUNCHPAD_FACTORY_DEPLOY_BLOCK,
    cacheInCloud: true,
  });
  const lpLogs = await options.getLogs({ target: GRADUATOR, eventAbi: LP_FEES_COLLECTED });
  const taxLogs = await options.getLogs({ target: HOOK, eventAbi: TAX_COLLECTED });
  const launchFee = await options.api.call({ target: LAUNCHPAD_FACTORY, abi: "uint256:launchFee" });
  const { protocolBps } = await options.api.call({ target: GRADUATOR, abi: DEFAULT_SPLIT_ABI });

  if (launches.length) {
    const launchFees = BigInt(launches.length) * BigInt(launchFee);
    dailyFees.addGasToken(launchFees, LABEL.launch);
    dailyRevenue.addGasToken(launchFees, LABEL.launchToProtocol);
  }

  const curves = allLaunches.map((log: any) => log.curve);
  const trades = curves.length ? await options.getLogs({ targets: curves, eventAbi: CURVE_TRADE }) : [];
  for (const trade of trades) {
    dailyFees.addGasToken(trade.feeEth, LABEL.curve);
    dailyRevenue.addGasToken(trade.feeEth, LABEL.curveToProtocol);
  }

  const addSplitFee = (amount: bigint, feeLabel: string, protocolLabel: string, tokenSideLabel: string) => {
    const toProtocol = (amount * BigInt(protocolBps)) / 10_000n;
    dailyFees.addGasToken(amount, feeLabel);
    dailyRevenue.addGasToken(toProtocol, protocolLabel);
    dailySupplySideRevenue.addGasToken(amount - toProtocol, tokenSideLabel);
  };
  for (const log of lpLogs) addSplitFee(log.ethFees, LABEL.lp, LABEL.lpToProtocol, LABEL.lpToTokenSide);
  for (const log of taxLogs) addSplitFee(log.amount, LABEL.tax, LABEL.taxToProtocol, LABEL.taxToTokenSide);
};

const addInPoolFees = async (options: FetchOptions, { factory, hook }: Stack, balances: FeeBalances) => {
  const { dailyFees, dailyRevenue, dailySupplySideRevenue } = balances;
  const quote = POOL_QUOTE[options.chain];
  // Native value (launch fee) is the gas token; pool fees are in the pool's quote asset.
  const addQuote = (balances: any, amount: bigint, label: string) =>
    quote ? balances.add(quote, amount, label) : balances.addGasToken(amount, label);

  const [launches, lpLogs, taxLogs, launchFee, protocolBps] = await Promise.all([
    options.getLogs({ target: factory, eventAbi: TOKEN_LAUNCHED_V4 }),
    options.getLogs({ target: factory, eventAbi: IN_POOL_LP_FEES_COLLECTED }),
    options.getLogs({ target: hook, eventAbi: TAX_COLLECTED }),
    options.api.call({ target: factory, abi: "uint256:launchFee" }),
    options.api.call({ target: factory, abi: "uint16:protocolFeeBps" }),
  ]);

  // launchFee() is 0 on the first Arc and Elysium factories.
  if (launches.length && BigInt(launchFee) > 0n) {
    const launchFees = BigInt(launches.length) * BigInt(launchFee);
    dailyFees.addGasToken(launchFees, LABEL.launch);
    dailyRevenue.addGasToken(launchFees, LABEL.launchToProtocol);
  }

  const addSplitFee = (amount: bigint, feeLabel: string, protocolLabel: string, tokenSideLabel: string) => {
    const toProtocol = (BigInt(amount) * BigInt(protocolBps)) / 10_000n;
    addQuote(dailyFees, BigInt(amount), feeLabel);
    addQuote(dailyRevenue, toProtocol, protocolLabel);
    addQuote(dailySupplySideRevenue, BigInt(amount) - toProtocol, tokenSideLabel);
  };
  for (const log of lpLogs) addSplitFee(log.quoteFees, LABEL.lp, LABEL.lpToProtocol, LABEL.lpToTokenSide);
  for (const log of taxLogs) addSplitFee(log.amount, LABEL.tax, LABEL.taxToProtocol, LABEL.taxToTokenSide);
};

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const balances = { dailyFees, dailyRevenue, dailySupplySideRevenue };

  if (options.chain === CHAIN.ROBINHOOD) await addBondingCurveFees(options, balances);
  const stacks = IN_POOL[options.chain].filter(({ deployed }) => deployed < options.toTimestamp);
  for (const stack of stacks) await addInPoolFees(options, stack, balances);

  return {
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
    dailySupplySideRevenue,
  };
};

const LAUNCH_FEE = "Launch fee paid by the creator per token: 0.0005 ETH on Robinhood Chain and Ink, and on the current factory 1 USDC on Arc and 0.012 HYPE on Elysium.";
const PROTOCOL_SHARE = "20% on pools opened at launch, 30% on Robinhood Chain pools graduated from the bonding curve";
const TOKEN_SHARE = "80% on pools opened at launch, 70% on Robinhood Chain pools graduated from the bonding curve";

const methodology = {
  Fees: "Launch fees, the 1% fee on bonding curve trades (Robinhood Chain), the 1% LP fee on goton's Uniswap v4 pools (quote side, counted when collected), and the buy/sell tax a creator sets on their token's pool.",
  UserFees: "Launch fees paid by token creators, plus bonding curve fees, LP fees and pool tax paid by traders.",
  Revenue: `All launch fees and bonding curve fees, plus the protocol share of LP fees and pool tax (${PROTOCOL_SHARE}).`,
  ProtocolRevenue: `All launch fees and bonding curve fees, plus the protocol share of LP fees and pool tax (${PROTOCOL_SHARE}), sent to the goton treasury.`,
  SupplySideRevenue: `The rest of LP fees and pool tax (${TOKEN_SHARE}), paid to each token's creator, holders, buyback or liquidity vault as the token's split sets.`,
};

const revenueBreakdown = {
  [LABEL.launchToProtocol]: "All launch fees, sent to the protocol.",
  [LABEL.curveToProtocol]: "All bonding curve fees, sent to the protocol.",
  [LABEL.lpToProtocol]: `Protocol share of LP fees: ${PROTOCOL_SHARE}.`,
  [LABEL.taxToProtocol]: `Protocol share of pool tax: ${PROTOCOL_SHARE}.`,
};

const feesBreakdown = {
  [LABEL.launch]: LAUNCH_FEE,
  [LABEL.curve]: "1% of each bonding curve trade on Robinhood Chain, in ETH.",
  [LABEL.lp]: "1% Uniswap v4 LP fee on goton pools, quote side, counted when collected from the locked positions.",
  [LABEL.tax]: "Buy/sell tax (up to 10%) set by the creator at launch, or the higher anti-snipe tax in the first 3 seconds, taken by the goton hook in the pool's quote asset (ETH, USDC or HYPE).",
};

const breakdownMethodology = {
  Fees: feesBreakdown,
  UserFees: feesBreakdown,
  Revenue: revenueBreakdown,
  ProtocolRevenue: revenueBreakdown,
  SupplySideRevenue: {
    [LABEL.lpToTokenSide]: `Token side of LP fees: ${TOKEN_SHARE}. Goes to the token's creator, holders, buyback or liquidity vault.`,
    [LABEL.taxToTokenSide]: `Token side of pool tax: ${TOKEN_SHARE}. Goes to the token's creator, holders, buyback or liquidity vault.`,
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: {
    [CHAIN.ROBINHOOD]: { start: "2026-12-08" },
    [CHAIN.ARC]: { start: "2026-12-10" }, // first goton launch on Arc
    [CHAIN.ELYSIUM]: { start: "2026-12-10" }, // first goton launch on Elysium
    [CHAIN.INK]: { start: "2026-12-26" }, // first goton factory on Ink was deployed on 2026-12-25 23:37 UTC
  },
  methodology,
  breakdownMethodology,
};

export default adapter;
