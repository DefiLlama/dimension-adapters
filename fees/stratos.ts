import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// Stratos: power perpetuals on Robinhood Chain, settled in USDG by the clearinghouse against each coin's pool.
// Events and the fee paths are in the Stratos repo: contracts/src/core/modules/StratosClearinghouseSpread.sol
// (`PoolEarned`), contracts/src/core/ledger/LedgerPositions.sol (`_setAside`, `_liquidateAt`) and
// contracts/src/core/modules/ClearinghouseGroups.sol (`liquidateAccount`) and contracts/src/core/pool/StratosPool.sol
// (`strikeProfitFee`).
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168"; // 6 decimals

// The production clearinghouse since block 136219050 (2026-12-12 09:15 UTC), and the ledger it replaced. Both are read
// for every window, so a day spanning the cutover is complete.
const CLEARINGHOUSE = "0xa03F9BC9Dc818d80470cD7683E7E83fA05D2B3Ae";
const OLD_CLEARINGHOUSE = "0x36ed60Df0D038fbE54De9aFaaB29C91CA3a9c9Ab";
// The old ledger emitted PoolEarned from this block (2026-12-01 05:21 UTC). Before it, a charge (SpreadPaid /
// LaunchFeePaid, $2.35 in all) has no split on-chain and is counted to the pool, which took the spread by default.
const POOL_EARNED_FROM = 127100020;
// Each pool's LP door (StratosPool), which mints the protocol's performance fee: pid 0 (ETH and BTC) and pid 1 (HYPE).
// Both are registered on the clearinghouse (poolOfDoor) and served the old ledger too; pools() is 2.
const POOL_DOORS = ["0xABff41c12E8A2495933A87736117F9BECdC31215", "0xB642337a68248379917544995063F68dC182E4E6"];

// Every charge a fill pays, as the ledger paid it out: kind 0 is the spread, 1 the trader profit fee. toPool went to the
// coin's pool (its LPs), toTeam to the protocol's bucket, toFiller to the keeper that filled the order. A referrer's
// part is paid out before this split and has its own event (FeeShared).
const POOL_EARNED = "event PoolEarned(uint32 indexed pid, bytes32 indexed coin, uint256 indexed id, uint8 kind, uint256 toPool, uint256 toTeam, uint256 toFiller)";
const FEE_SHARED = "event FeeShared(uint256 indexed id, address indexed account, address indexed referrer, uint256 amount)";
const SPREAD_PAID = "event SpreadPaid(uint256 indexed id, bytes32 indexed coin, uint256 amount, uint256 hPpm, uint256 price)";
const LAUNCH_FEE_PAID = "event LaunchFeePaid(uint256 indexed id, uint256 amount, uint256 ppm)";
// The pool's performance fee: profitFeeBps (2000 now) of the rise in NAV per share above the high-water mark, at most once
// a period (7 days), minted to the protocol as new pool shares. `fee` is that value in USDG (6 decimals) at the strike.
const PROFIT_FEE_STRUCK = "event ProfitFeeStruck(uint256 nps, uint256 fee, uint256 shares, uint256 hwm)";
const LIQUIDATED = "event Liquidated(uint256 indexed id, address indexed liquidator, address indexed account, uint32 market, int256 equity, uint256 reward, uint256 badDebt, uint256 price, uint256 notional, uint256 fee)";
const ACCOUNT_LIQUIDATED = "event AccountLiquidated(address indexed account, uint256 indexed sub, address indexed liquidator, uint256 fraction, int256 equity, uint256 maintenance, uint256 fee)";
// The LPs' share of the non-liquidator half of a liquidation fee (LedgerMath._lpShare): 63%. Set to 6300 bps by
// GuardSet("lpFeeShare") on the old ledger at block 123243773, before its first trade, and read 6300 from
// reviewParams().lpFeeShare on both ledgers. A constant because public Robinhood Chain RPCs keep no state older
// than about a day, so a read would make past days unrefillable; a change emits GuardSet and must be added here.
const LP_FEE_SHARE = 0.63;

const L = {
  spread: "Trading Spread",
  profit: "Profit Fees",
  liquidation: "Liquidation Fees",
  spreadLps: "Trading Spread To LPs",
  spreadFillers: "Trading Spread To Fillers",
  spreadReferrers: "Trading Spread To Referrers",
  spreadProtocol: "Trading Spread To Protocol",
  profitLps: "Profit Fees To LPs",
  profitFillers: "Profit Fees To Fillers",
  profitReferrers: "Profit Fees To Referrers",
  profitProtocol: "Profit Fees To Protocol",
  liquidationLiquidators: "Liquidation Fees To Liquidators",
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
  const fromBlock = await options.getFromBlock();

  const [earned, shared, liquidated, accountLiquidated, performance] = await Promise.all([
    options.getLogs({ targets, eventAbi: POOL_EARNED, onlyArgs: false }),
    options.getLogs({ targets, eventAbi: FEE_SHARED, onlyArgs: false }),
    options.getLogs({ targets, eventAbi: LIQUIDATED }),
    options.getLogs({ targets, eventAbi: ACCOUNT_LIQUIDATED }),
    options.getLogs({ targets: POOL_DOORS, eventAbi: PROFIT_FEE_STRUCK }),
  ]);

  // the charge each position paid in each transaction, to tell a referrer's share of a spread from one of a profit fee
  const kindOf = new Map<string, number>();
  for (const { args, transactionHash } of earned) {
    const kind = Number(args.kind);
    kindOf.set(`${transactionHash.toLowerCase()}-${args.id}`, kind);
    const [fees, lps, fillers, protocol] = kind === 0
      ? [L.spread, L.spreadLps, L.spreadFillers, L.spreadProtocol]
      : [L.profit, L.profitLps, L.profitFillers, L.profitProtocol];
    dailyFees.add(USDG, BigInt(args.toPool) + BigInt(args.toTeam) + BigInt(args.toFiller), fees);
    dailySupplySideRevenue.add(USDG, args.toPool, lps);
    dailySupplySideRevenue.add(USDG, args.toFiller, fillers);
    dailyRevenue.add(USDG, args.toTeam, protocol);
  }
  for (const { args, transactionHash } of shared) {
    // the profit-fee share was the only one until the spread share (2026-12-14); a share with no PoolEarned beside it
    // (none on-chain so far) is taken as a profit fee's
    const isSpread = kindOf.get(`${transactionHash.toLowerCase()}-${args.id}`) === 0;
    dailyFees.add(USDG, args.amount, isSpread ? L.spread : L.profit);
    dailySupplySideRevenue.add(USDG, args.amount, isSpread ? L.spreadReferrers : L.profitReferrers);
  }

  // the old ledger's first days, before PoolEarned existed (see POOL_EARNED_FROM)
  if (fromBlock < POOL_EARNED_FROM) {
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

  // Liquidation fees: half to the liquidator, the other half split between the coin's pool (lpFeeShare) and the
  // protocol. When the liquidator's half is under the keeper minimum the protocol tops it up from its own fees: that
  // top-up is the protocol's money, not a fee, so the liquidator's part is counted only up to what the fee leaves.
  {
    const lpShareBps = BigInt(Math.round(LP_FEE_SHARE * 10000));
    const addLiquidation = (fee: bigint, reward: bigint) => {
      const toLps = ((fee - fee / 2n) * lpShareBps) / 10000n;
      const toLiquidator = reward < fee - toLps ? reward : fee - toLps;
      dailyFees.add(USDG, fee, L.liquidation);
      dailySupplySideRevenue.add(USDG, toLiquidator, L.liquidationLiquidators);
      dailySupplySideRevenue.add(USDG, toLps, L.liquidationLps);
      dailyRevenue.add(USDG, fee - toLps - toLiquidator, L.liquidationProtocol);
    };
    for (const l of liquidated) addLiquidation(BigInt(l.fee), BigInt(l.reward));
    // a cross-margin account pays one fee for the whole account, half to the caller (ClearinghouseGroups._crossFee)
    for (const l of accountLiquidated) addLiquidation(BigInt(l.fee), BigInt(l.fee) / 2n);
  }

  // everything above is paid by traders; the performance fee below is paid by the pools' LPs
  const dailyUserFees = dailyFees.clone();

  // The pools' performance fee, a cut of LP profit (most of which is traders' losses, not counted as fees), paid to the
  // protocol in new pool shares. A strike under the high-water mark emits fee 0.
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
  Revenue: "What the Stratos protocol keeps: its share of trading spread, profit fees and liquidation fees, and the pools' performance fee (20% of each pool's gain in value per share above its high-water mark, taken weekly as new pool shares).",
  ProtocolRevenue: "All revenue goes to the Stratos protocol (there is no token): its share of trading spread, profit fees and liquidation fees, and the pools' performance fee.",
  SupplySideRevenue: "The part of trading spread, profit fees and liquidation fees paid to the pools' liquidity providers, to the keepers who fill orders and liquidate positions, and to referrers.",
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
    [L.spreadFillers]: "Part of the trading spread paid to the keeper that filled the order.",
    [L.spreadReferrers]: "Part of the trading spread set aside for the trader's referrer.",
    [L.profitLps]: "Part of profit fees paid into the coin's pool, owned by its liquidity providers.",
    [L.profitFillers]: "Part of profit fees paid to the keeper that filled the order.",
    [L.profitReferrers]: "Part of profit fees set aside for the trader's referrer.",
    [L.liquidationLiquidators]: "Half of each liquidation fee, paid to whoever liquidated the position.",
    [L.liquidationLps]: "The pool's share of the other half of each liquidation fee, paid to its liquidity providers.",
  },
  Revenue: {
    [L.spreadProtocol]: "Part of the trading spread kept by the Stratos protocol.",
    [L.profitProtocol]: "Part of profit fees kept by the Stratos protocol.",
    [L.liquidationProtocol]: "The protocol's share of the non-liquidator half of each liquidation fee.",
    [L.performanceProtocol]: "The pools' performance fee, all of it paid to the protocol in new pool shares.",
  },
  ProtocolRevenue: {
    [L.spreadProtocol]: "Part of the trading spread kept by the Stratos protocol.",
    [L.profitProtocol]: "Part of profit fees kept by the Stratos protocol.",
    [L.liquidationProtocol]: "The protocol's share of the non-liquidator half of each liquidation fee.",
    [L.performanceProtocol]: "The pools' performance fee, all of it paid to the protocol in new pool shares.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ROBINHOOD],
  start: "2026-11-25", // first Opened on the first ledger: block 123329945, 2026-11-25 22:58 UTC
  methodology,
  breakdownMethodology,
};

export default adapter;
