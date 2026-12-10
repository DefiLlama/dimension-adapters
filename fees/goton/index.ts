import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";

// Contracts verified on Sourcify (Robinhood Chain, 4663)
const LAUNCHPAD_FACTORY = "0xc705CD4A255c6e59446Ae649F8786d8E94b4bA64";
const LAUNCHPAD_FACTORY_DEPLOY_BLOCK = 132478813;
const GRADUATOR = "0xA7d15A5Cd49a4a9764Ef23193c54f2e9479eE377";
const HOOK = "0x02c618481f48159AA40C7D081B387056D0df20CC";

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

const fetch = async (options: FetchOptions) => {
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

const methodology = {
  Fees: "A 0.0005 ETH fee per token launch, a 1% fee on bonding curve trades, the 1% LP fee on graduated Uniswap v4 pools (ETH side, counted when collected) and the optional buy/sell tax a creator sets on their token's pool.",
  UserFees: "Launch fees paid by token creators, plus bonding curve fees, LP fees and pool tax paid by traders.",
  Revenue: "All launch fees and bonding curve fees, plus 30% of LP fees and pool tax.",
  ProtocolRevenue: "All launch fees and bonding curve fees, plus 30% of LP fees and pool tax, sent to the goton treasury.",
  SupplySideRevenue: "70% of LP fees and pool tax, paid to each token's creator, holders, buyback or liquidity vault as the token's split sets.",
};

const breakdownMethodology = {
  Fees: {
    [LABEL.launch]: "0.0005 ETH paid by the creator per token launch.",
    [LABEL.curve]: "1% of each bonding curve trade, in ETH.",
    [LABEL.lp]: "1% Uniswap v4 LP fee on graduated pools, ETH side, counted when collected from the locked positions.",
    [LABEL.tax]: "Optional buy/sell tax (0 to 10%) set by the creator, taken in ETH by the goton hook.",
  },
  UserFees: {
    [LABEL.launch]: "0.0005 ETH paid by the creator per token launch.",
    [LABEL.curve]: "1% of each bonding curve trade, paid by the trader in ETH.",
    [LABEL.lp]: "1% Uniswap v4 LP fee paid by traders on graduated pools, ETH side.",
    [LABEL.tax]: "Optional buy/sell tax (0 to 10%) paid by traders in ETH.",
  },
  Revenue: {
    [LABEL.launchToProtocol]: "All launch fees, sent to the protocol.",
    [LABEL.curveToProtocol]: "All bonding curve fees, sent to the protocol.",
    [LABEL.lpToProtocol]: "30% of LP fees, sent to the protocol.",
    [LABEL.taxToProtocol]: "30% of pool tax, sent to the protocol.",
  },
  ProtocolRevenue: {
    [LABEL.launchToProtocol]: "All launch fees, sent to the protocol.",
    [LABEL.curveToProtocol]: "All bonding curve fees, sent to the protocol.",
    [LABEL.lpToProtocol]: "30% of LP fees, sent to the protocol.",
    [LABEL.taxToProtocol]: "30% of pool tax, sent to the protocol.",
  },
  SupplySideRevenue: {
    [LABEL.lpToTokenSide]: "70% of LP fees, to the token's creator, holders, buyback or liquidity vault.",
    [LABEL.taxToTokenSide]: "70% of pool tax, to the token's creator, holders, buyback or liquidity vault.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ROBINHOOD],
  start: "2026-12-08",
  methodology,
  breakdownMethodology,
};

export default adapter;
