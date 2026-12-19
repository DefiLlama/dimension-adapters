import ADDRESSES from "../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

const USDG = ADDRESSES.robinhood.USDG;

// current clearinghouse and the one it replaced, both in stratos.cash's app config
const CLEARINGHOUSE = "0xa03F9BC9Dc818d80470cD7683E7E83fA05D2B3Ae";
const OLD_CLEARINGHOUSE = "0x36ed60Df0D038fbE54De9aFaaB29C91CA3a9c9Ab";
const CUTOVER_BLOCK = 136219050; // first block on the current clearinghouse (2026-12-12)
// PoolEarned exists from this block; earlier SpreadPaid/LaunchFeePaid charges have no split and all went to the pool
const POOL_EARNED_FROM = 127100020;
// pool contracts (ETH+BTC, HYPE) that mint the protocol's performance fee, from stratos.cash's app config
const POOL_DOORS = ["0xABff41c12E8A2495933A87736117F9BECdC31215", "0xB642337a68248379917544995063F68dC182E4E6"];
// the team's keeper, which relays every fill and most liquidations (confirmed by the team on PR #12080)
const TEAM_KEEPER = "0x3bdcc3c29adb1047f3d0ebc848b4ce8d73aff3de";

// kind 0 = spread, 1 = knock-out profit fee; the referrer's part is paid before this split (FeeShared)
const POOL_EARNED = "event PoolEarned(uint32 indexed pid, bytes32 indexed coin, uint256 indexed id, uint8 kind, uint256 toPool, uint256 toTeam, uint256 toFiller)";
const FEE_SHARED = "event FeeShared(uint256 indexed id, address indexed account, address indexed referrer, uint256 amount)";
const SPREAD_PAID = "event SpreadPaid(uint256 indexed id, bytes32 indexed coin, uint256 amount, uint256 hPpm, uint256 price)";
const LAUNCH_FEE_PAID = "event LaunchFeePaid(uint256 indexed id, uint256 amount, uint256 ppm)";
const PROFIT_FEE_STRUCK = "event ProfitFeeStruck(uint256 nps, uint256 fee, uint256 shares, uint256 hwm)";
const LIQUIDATED = "event Liquidated(uint256 indexed id, address indexed liquidator, address indexed account, uint32 market, int256 equity, uint256 reward, uint256 badDebt, uint256 price, uint256 notional, uint256 fee)";
const ACCOUNT_LIQUIDATED = "event AccountLiquidated(address indexed account, uint256 indexed sub, address indexed liquidator, uint256 fraction, int256 equity, uint256 maintenance, uint256 fee)";
const REVIEW_PARAMS = "function reviewParams() view returns (uint256 lpFeeShare)";

const L = {
  spread: "Trading Spread",
  profit: "Profit Fees",
  liquidation: "Liquidation Fees",
  spreadLps: "Trading Spread To LPs",
  spreadKeeper: "Trading Spread To Team Keeper",
  spreadReferrers: "Trading Spread To Referrers",
  spreadProtocol: "Trading Spread To Protocol",
  profitLps: "Profit Fees To LPs",
  profitKeeper: "Profit Fees To Team Keeper",
  profitReferrers: "Profit Fees To Referrers",
  profitProtocol: "Profit Fees To Protocol",
  liquidationLiquidators: "Liquidation Fees To Liquidators",
  liquidationKeeper: "Liquidation Fees To Team Keeper",
  liquidationLps: "Liquidation Fees To LPs",
  liquidationProtocol: "Liquidation Fees To Protocol",
  performance: "Pool Performance Fees",
  performanceProtocol: "Pool Performance Fees To Protocol",
};

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const targets = [CLEARINGHOUSE, OLD_CLEARINGHOUSE];

  const [earned, shared, liquidated, accountLiquidated, performance] = await Promise.all([
    options.getLogs({ targets, eventAbi: POOL_EARNED, onlyArgs: false }),
    options.getLogs({ targets, eventAbi: FEE_SHARED, onlyArgs: false }),
    options.getLogs({ targets, eventAbi: LIQUIDATED }),
    options.getLogs({ targets, eventAbi: ACCOUNT_LIQUIDATED }),
    options.getLogs({ targets: POOL_DOORS, eventAbi: PROFIT_FEE_STRUCK }),
  ]);

  const kindOf = new Map<string, number>();
  for (const { args, transactionHash } of earned) {
    const kind = Number(args.kind);
    kindOf.set(`${transactionHash.toLowerCase()}-${args.id}`, kind);
    const [fees, lps, keeper, protocol] = kind === 0
      ? [L.spread, L.spreadLps, L.spreadKeeper, L.spreadProtocol]
      : [L.profit, L.profitLps, L.profitKeeper, L.profitProtocol];
    dailyFees.add(USDG, BigInt(args.toPool) + BigInt(args.toTeam) + BigInt(args.toFiller), fees);
    dailySupplySideRevenue.add(USDG, args.toPool, lps);
    // PoolEarned doesn't name the filler; the team keeper relays every fill
    dailyRevenue.add(USDG, args.toFiller, keeper);
    dailyRevenue.add(USDG, args.toTeam, protocol);
  }
  for (const { args, transactionHash } of shared) {
    // a referrer share with no PoolEarned in the same tx is a profit fee's
    const isSpread = kindOf.get(`${transactionHash.toLowerCase()}-${args.id}`) === 0;
    dailyFees.add(USDG, args.amount, isSpread ? L.spread : L.profit);
    dailySupplySideRevenue.add(USDG, args.amount, isSpread ? L.spreadReferrers : L.profitReferrers);
  }

  if ((await options.getFromBlock()) < POOL_EARNED_FROM) {
    const [spreads, profitFees] = await Promise.all([
      options.getLogs({ target: OLD_CLEARINGHOUSE, eventAbi: SPREAD_PAID, onlyArgs: false }),
      options.getLogs({ target: OLD_CLEARINGHOUSE, eventAbi: LAUNCH_FEE_PAID, onlyArgs: false }),
    ]);
    for (const l of spreads) {
      if (Number(l.blockNumber) >= POOL_EARNED_FROM) continue;
      dailyFees.add(USDG, l.args.amount, L.spread);
      dailySupplySideRevenue.add(USDG, l.args.amount, L.spreadLps);
    }
    for (const l of profitFees) {
      if (Number(l.blockNumber) >= POOL_EARNED_FROM) continue;
      dailyFees.add(USDG, l.args.amount, L.profit);
      dailySupplySideRevenue.add(USDG, l.args.amount, L.profitLps);
    }
  }

  // half of a liquidation fee to the liquidator, lpFeeShare of the rest to the pool, the remainder to the protocol;
  // a keeper top-up above the liquidator's half is the protocol's own money, not a fee
  if (liquidated.length || accountLiquidated.length) {
    const ledger = (await options.getToBlock()) >= CUTOVER_BLOCK ? CLEARINGHOUSE : OLD_CLEARINGHOUSE;
    const lpFeeShareBps = BigInt(await options.toApi.call({ target: ledger, abi: REVIEW_PARAMS }));
    const addLiquidation = (fee: bigint, reward: bigint, liquidator: string) => {
      const toLps = ((fee - fee / 2n) * lpFeeShareBps) / 10000n;
      const toLiquidator = reward < fee - toLps ? reward : fee - toLps;
      dailyFees.add(USDG, fee, L.liquidation);
      if (liquidator.toLowerCase() === TEAM_KEEPER) dailyRevenue.add(USDG, toLiquidator, L.liquidationKeeper);
      else dailySupplySideRevenue.add(USDG, toLiquidator, L.liquidationLiquidators);
      dailySupplySideRevenue.add(USDG, toLps, L.liquidationLps);
      dailyRevenue.add(USDG, fee - toLps - toLiquidator, L.liquidationProtocol);
    };
    for (const l of liquidated) addLiquidation(BigInt(l.fee), BigInt(l.reward), l.liquidator);
    // a cross-margin account liquidation pays half its fee to the caller
    for (const l of accountLiquidated) addLiquidation(BigInt(l.fee), BigInt(l.fee) / 2n, l.liquidator);
  }

  const dailyUserFees = dailyFees.clone();

  // paid by the pools' LPs, so not part of user fees; a strike under the high-water mark emits fee 0
  for (const l of performance) {
    dailyFees.add(USDG, l.fee, L.performance);
    dailyRevenue.add(USDG, l.fee, L.performanceProtocol);
  }

  return {
    dailyFees,
    dailyUserFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
    dailySupplySideRevenue,
  };
};

const methodology = {
  Fees: "Everything traders pay on Stratos (the spread charged on each fill, the fee on a winning knock-out's profit, and liquidation fees), plus the performance fee each pool pays the protocol out of its LPs' profit. Funding is not counted: it is settled inside each position's value between traders and the pool. Price impact charges are not counted either: they stay with the pool as a budget for rebates to trades that reduce its risk.",
  UserFees: "Everything traders pay on Stratos: trading spread, profit fees and liquidation fees.",
  Revenue: "What the Stratos protocol keeps: its share of trading spread, profit fees and liquidation fees, the filler and liquidator rewards paid to the team's own keeper, and the pools' performance fee (20% of each pool's gain in value per share above its high-water mark, taken weekly as new pool shares).",
  ProtocolRevenue: "All revenue goes to the Stratos protocol (there is no token): its share of trading spread, profit fees and liquidation fees, the rewards paid to the team's own keeper, and the pools' performance fee.",
  SupplySideRevenue: "The part of trading spread, profit fees and liquidation fees paid to the pools' liquidity providers, to outside liquidators and to referrers.",
};

const breakdownMethodology = {
  Fees: {
    [L.spread]: "Spread charged on every open and close, set by the size of the trade and the market's volatility.",
    [L.profit]: "Fee on the profit of a winning knock-out position when it closes.",
    [L.liquidation]: "Fee taken from a position (or a cross-margin account) when it is liquidated.",
    [L.performance]: "Performance fee each pool pays the protocol: 20% of the rise in its value per share above the high-water mark, taken at most weekly as new pool shares and valued in USDG when taken.",
  },
  UserFees: {
    [L.spread]: "Spread charged on every open and close, set by the size of the trade and the market's volatility.",
    [L.profit]: "Fee on the profit of a winning knock-out position when it closes.",
    [L.liquidation]: "Fee taken from a position (or a cross-margin account) when it is liquidated.",
  },
  SupplySideRevenue: {
    [L.spreadLps]: "Part of the trading spread paid into the coin's pool, owned by its liquidity providers.",
    [L.spreadReferrers]: "Part of the trading spread set aside for the trader's referrer.",
    [L.profitLps]: "Part of profit fees paid into the coin's pool, owned by its liquidity providers.",
    [L.profitReferrers]: "Part of profit fees set aside for the trader's referrer.",
    [L.liquidationLiquidators]: "Half of each liquidation fee, paid to an outside liquidator.",
    [L.liquidationLps]: "The pool's share of the other half of each liquidation fee, paid to its liquidity providers.",
  },
  Revenue: {
    [L.spreadProtocol]: "Part of the trading spread kept by the Stratos protocol.",
    [L.spreadKeeper]: "Flat filler reward ($0.04 per fill) taken from the trading spread and paid to the team's keeper, which relays every fill and pays its gas.",
    [L.profitProtocol]: "Part of profit fees kept by the Stratos protocol.",
    [L.profitKeeper]: "Flat filler reward taken from profit fees and paid to the team's keeper.",
    [L.liquidationProtocol]: "The protocol's share of the non-liquidator half of each liquidation fee.",
    [L.liquidationKeeper]: "The liquidator's half of each liquidation fee, when the team's keeper ran the liquidation.",
    [L.performanceProtocol]: "The pools' performance fee, all of it paid to the protocol in new pool shares.",
  },
  ProtocolRevenue: {
    [L.spreadProtocol]: "Part of the trading spread kept by the Stratos protocol.",
    [L.spreadKeeper]: "Flat filler reward ($0.04 per fill) taken from the trading spread and paid to the team's keeper, which relays every fill and pays its gas.",
    [L.profitProtocol]: "Part of profit fees kept by the Stratos protocol.",
    [L.profitKeeper]: "Flat filler reward taken from profit fees and paid to the team's keeper.",
    [L.liquidationProtocol]: "The protocol's share of the non-liquidator half of each liquidation fee.",
    [L.liquidationKeeper]: "The liquidator's half of each liquidation fee, when the team's keeper ran the liquidation.",
    [L.performanceProtocol]: "The pools' performance fee, all of it paid to the protocol in new pool shares.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ROBINHOOD],
  start: "2026-11-25",
  methodology,
  breakdownMethodology,
};

export default adapter;
