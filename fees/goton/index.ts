import ADDRESSES from "../../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";

// Contracts verified on Sourcify (Robinhood Chain, 4663)
const LAUNCHPAD_FACTORY = "0xc705CD4A255c6e59446Ae649F8786d8E94b4bA64";
const LAUNCHPAD_FACTORY_DEPLOY_BLOCK = 132478813;
const GRADUATOR = "0xA7d15A5Cd49a4a9764Ef23193c54f2e9479eE377";
const HOOK = "0x02c618481f48159AA40C7D081B387056D0df20CC";

// Arc (5042) and Elysium (99901): tokens launch straight into a locked Uniswap v4 pool through
// an in-pool factory (no bonding curve). LP fees (quote side) and the pool tax go through each
// token's fee splitter, which sends protocolFeeBps() to the protocol.
// Arc hook: https://explorer.arc.io/address/0x02c618481f48159AA40C7D081B387056D0df20CC
// Arc factory: https://explorer.arc.io/address/0x73487Dc20dbD4086e3a679f98634BaA6B273C4b0
// Elysium hook: https://elysium.kinetiq.xyz/explorer/address/0x0bEEbD2FF17C13943cB33a0249F7ae357786e0Cc
// Elysium factory: https://elysium.kinetiq.xyz/explorer/address/0xf08b4B11568d4ca962e8C71A1B28d6051b405E51
const IN_POOL: Record<string, { factory: string; hook: string; quote?: string }> = {
  [CHAIN.ARC]: {
    factory: "0x73487Dc20dbD4086e3a679f98634BaA6B273C4b0",
    hook: "0x02c618481f48159AA40C7D081B387056D0df20CC",
    quote: ADDRESSES.arc.USDC, // pools are quoted in the 6-decimal USDC ERC-20
  },
  [CHAIN.ELYSIUM]: {
    factory: "0xf08b4B11568d4ca962e8C71A1B28d6051b405E51",
    hook: "0x0bEEbD2FF17C13943cB33a0249F7ae357786e0Cc",
    // quote is native HYPE
  },
};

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

const fetchRobinhood = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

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

  return {
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
    dailySupplySideRevenue,
  };
};

const fetchInPool = async (options: FetchOptions) => {
  const { factory, hook, quote } = IN_POOL[options.chain];
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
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

  // launchFee() is 0 on both chains today; counted in case it is turned on.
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

  return {
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
    dailySupplySideRevenue,
  };
};

const fetch = async (options: FetchOptions) =>
  options.chain === CHAIN.ROBINHOOD ? fetchRobinhood(options) : fetchInPool(options);

const methodology = {
  Fees: "Robinhood Chain: a 0.0005 ETH fee per token launch, a 1% fee on bonding curve trades and the 1% LP fee on graduated Uniswap v4 pools (ETH side, counted when collected). Arc and Elysium: the 1% LP fee on goton's Uniswap v4 pools (USDC or HYPE side, counted when collected). On every chain, the optional buy/sell tax a creator sets on their token's pool.",
  UserFees: "Launch fees paid by token creators on Robinhood Chain, plus bonding curve fees, LP fees and pool tax paid by traders on Robinhood Chain, Arc and Elysium.",
  Revenue: "All launch fees and bonding curve fees on Robinhood Chain, plus the protocol share of LP fees and pool tax: 30% on Robinhood Chain, 20% on Arc and Elysium.",
  ProtocolRevenue: "All launch fees and bonding curve fees on Robinhood Chain, plus 30% (Robinhood Chain) or 20% (Arc, Elysium) of LP fees and pool tax, sent to the goton treasury.",
  SupplySideRevenue: "The rest of LP fees and pool tax (70% on Robinhood Chain, 80% on Arc and Elysium), paid to each token's creator, holders, buyback or liquidity vault as the token's split sets.",
};

const breakdownMethodology = {
  Fees: {
    [LABEL.launch]: "0.0005 ETH paid by the creator per token launch.",
    [LABEL.curve]: "1% of each bonding curve trade, in ETH.",
    [LABEL.lp]: "1% Uniswap v4 LP fee on goton pools (graduated pools on Robinhood Chain, every pool on Arc and Elysium), quote side, counted when collected from the locked positions.",
    [LABEL.tax]: "Optional buy/sell tax (0 to 10%) set by the creator, taken by the goton hook in the pool's quote asset (ETH, USDC or HYPE).",
  },
  UserFees: {
    [LABEL.launch]: "0.0005 ETH paid by the creator per token launch.",
    [LABEL.curve]: "1% of each bonding curve trade, paid by the trader in ETH.",
    [LABEL.lp]: "1% Uniswap v4 LP fee paid by traders on goton pools, quote side.",
    [LABEL.tax]: "Optional buy/sell tax (0 to 10%) paid by traders in the pool's quote asset.",
  },
  Revenue: {
    [LABEL.launchToProtocol]: "All launch fees, sent to the protocol.",
    [LABEL.curveToProtocol]: "All bonding curve fees, sent to the protocol.",
    [LABEL.lpToProtocol]: "30% (Robinhood Chain) or 20% (Arc, Elysium) of LP fees, sent to the protocol.",
    [LABEL.taxToProtocol]: "30% (Robinhood Chain) or 20% (Arc, Elysium) of pool tax, sent to the protocol.",
  },
  ProtocolRevenue: {
    [LABEL.launchToProtocol]: "All launch fees, sent to the protocol.",
    [LABEL.curveToProtocol]: "All bonding curve fees, sent to the protocol.",
    [LABEL.lpToProtocol]: "30% (Robinhood Chain) or 20% (Arc, Elysium) of LP fees, sent to the protocol.",
    [LABEL.taxToProtocol]: "30% (Robinhood Chain) or 20% (Arc, Elysium) of pool tax, sent to the protocol.",
  },
  SupplySideRevenue: {
    [LABEL.lpToTokenSide]: "70% (Robinhood Chain) or 80% (Arc, Elysium) of LP fees, to the token's creator, holders, buyback or liquidity vault.",
    [LABEL.taxToTokenSide]: "70% (Robinhood Chain) or 80% (Arc, Elysium) of pool tax, to the token's creator, holders, buyback or liquidity vault.",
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
  },
  methodology,
  breakdownMethodology,
};

export default adapter;
