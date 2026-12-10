import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";

/**
 * On Curb (https://oncurb.fun, https://x.com/oncurbfun) - memecoin launchpad on Robinhood Chain.
 *
 * Every coin is a plain ERC-20 launched by CurbFactory into its own Uniswap v4 pool. All of those
 * pools share one hook (CurbHook 0xe08C3057A1402c7dc18972264811A192B8F7eACc) that sets the fee from
 * the coin's trading schedule: 1% base, plus a capped opening / after-hours fee on some coins.
 * The launch liquidity is owned by the factory, so the factory collects the pool's LP fees and
 * the hook's fees above the 1% base together, and emits one Collected event per collection.
 * Source (verified, Sourcify exact match): https://robinhoodchain.blockscout.com/address/0x27fA2d9323a9C5Bdcdd502f73D30731396A39Db8
 *
 * Fees counted here:
 *  1. Launched coins (CurbFactory.Collected): fees in the pool's pair currency (ETH for almost every
 *     coin) are split by constants in CurbFactory.collect():
 *       CREATOR_BPS 7000 -> the coin's creator
 *       OPEN24_BPS  1000 -> buy-and-burn of the platform token $ONCURB
 *       OPS_BPS     1500 -> On Curb operations
 *       rest         500 -> a bid wall (buy orders below the price) for that same coin
 *     Fees taken in the coin itself (only exact-output trades or coins that chose the
 *     sellFeeInToken add-on) are not counted: 70% go to the creator in the coin and 30% are
 *     burned, and most of these coins have no price feed.
 *  2. Referrals (CurbFactory.Referred): a referred trade sends a tenth of its LP fee to the
 *     referrer instead of the pool (the trader pays the same), so it is a fee that never reaches
 *     Collected. The website's own default referrer is the operations wallet, which is protocol
 *     revenue; any other referrer is supply-side.
 *  3. The platform token's own pool (OncurbLaunch.FeesCollected): $ONCURB trades in a plain
 *     Uniswap v4 pool (no hook, 1%) whose launch liquidity is locked in OncurbLaunch. Its ETH fees go
 *     to CreatorSplit (CLOSED_BPS 200 -> $CLOSED buy-and-burn, then thirds: $ONCURB buy-and-burn,
 *     $ONCURB floor (buys and burns when the floor is full), weekly user drop fund). Its $ONCURB-side
 *     fees are burned.
 */

const FACTORY = "0x27fA2d9323a9C5Bdcdd502f73D30731396A39Db8";
const ONCURB_LAUNCH = "0x4Bca5f055c24d5Ef82f2a9f9289F47D72396Ff02";
const ONCURB = "0x2b7e24cF12070E1A5abfd5cbE2edDe51E529A2Ec";
const OPS = "0xaae27aabe3ebcf57dd5c98e3ca8e09d43bfcf052"; // CurbFactory.ops(), also the site's default referrer
const NATIVE = "0x0000000000000000000000000000000000000000";

// CurbFactory constants (shares of pair-currency fees)
const CREATOR_SHARE = 0.7;
const ONCURB_BUYBACK_SHARE = 0.1;
const OPS_SHARE = 0.15;
const BID_WALL_SHARE = 0.05;

// CreatorSplit (0xB23A7ebb38AF1A698066055A935CB457Ee1A45B2): 2% to the $CLOSED sink, the rest in thirds
const CLOSED_SHARE = 0.02;
const ONCURB_BURN_SHARE = (1 - CLOSED_SHARE) * (2 / 3); // buy-and-burn third + floor third
const DROP_FUND_SHARE = (1 - CLOSED_SHARE) / 3;

const LABEL = {
  creator: METRIC.CREATOR_FEES,
  buyback: METRIC.TOKEN_BUY_BACK,
  ops: "Operations Share",
  wall: "Coin Bid Wall",
  refOps: "Referral Fees To On Curb",
  refOther: "Referral Fees To Referrers",
  oncurbPool: "ONCURB Pool Fees",
  oncurbBurned: "ONCURB Pool Fees Burned",
  closed: "CLOSED Buy Back",
  drops: "Weekly Drop Fund",
};

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  // 1. launched coins
  const collected = await options.getLogs({
    target: FACTORY,
    eventAbi: "event Collected(bytes32 indexed id, uint256 pairFees, uint256 tokenFees, uint256 tokenBurned)",
  });
  const ids = [...new Set(collected.map((l: any) => l.id as string))];
  const shops = ids.length
    ? await options.api.multiCall({
      target: FACTORY,
      abi: "function shops(bytes32) view returns (address creator, address feeRecipient, bool recipientLocked, address token, address pair, uint256 wallReserve)",
      calls: ids,
    })
    : [];
  const pairOf: Record<string, string> = {};
  ids.forEach((id, i) => { pairOf[id] = shops[i].pair; });

  for (const l of collected) {
    const pair = pairOf[l.id];
    const fee = Number(l.pairFees);
    if (!fee) continue;
    dailyFees.add(pair, fee * CREATOR_SHARE, LABEL.creator);
    dailyFees.add(pair, fee * ONCURB_BUYBACK_SHARE, LABEL.buyback);
    dailyFees.add(pair, fee * OPS_SHARE, LABEL.ops);
    dailyFees.add(pair, fee * BID_WALL_SHARE, LABEL.wall);

    dailySupplySideRevenue.add(pair, fee * CREATOR_SHARE, LABEL.creator);
    dailySupplySideRevenue.add(pair, fee * BID_WALL_SHARE, LABEL.wall);
    dailyRevenue.add(pair, fee * ONCURB_BUYBACK_SHARE, LABEL.buyback);
    dailyRevenue.add(pair, fee * OPS_SHARE, LABEL.ops);
    dailyHoldersRevenue.add(pair, fee * ONCURB_BUYBACK_SHARE, LABEL.buyback);
    dailyProtocolRevenue.add(pair, fee * OPS_SHARE, LABEL.ops);
  }

  // 2. referrals
  const referred = await options.getLogs({
    target: FACTORY,
    eventAbi: "event Referred(bytes32 indexed id, address indexed referrer, address currency, uint256 amount)",
  });
  for (const l of referred) {
    const toOps = String(l.referrer).toLowerCase() === OPS;
    const label = toOps ? LABEL.refOps : LABEL.refOther;
    dailyFees.add(l.currency, l.amount, label);
    if (toOps) {
      dailyRevenue.add(l.currency, l.amount, label);
      dailyProtocolRevenue.add(l.currency, l.amount, label);
    } else {
      dailySupplySideRevenue.add(l.currency, l.amount, label);
    }
  }

  // 3. the platform token's own pool
  const home = await options.getLogs({
    target: ONCURB_LAUNCH,
    eventAbi: "event FeesCollected(uint256 eth, uint256 burned)",
  });
  for (const l of home) {
    const eth = Number(l.eth);
    if (eth) {
      dailyFees.add(NATIVE, eth, LABEL.oncurbPool);
      dailyRevenue.add(NATIVE, eth, LABEL.oncurbPool);
      dailyHoldersRevenue.add(NATIVE, eth * ONCURB_BURN_SHARE, LABEL.buyback);
      dailyProtocolRevenue.add(NATIVE, eth * DROP_FUND_SHARE, LABEL.drops);
      dailyProtocolRevenue.add(NATIVE, eth * CLOSED_SHARE, LABEL.closed);
    }
    if (Number(l.burned)) {
      dailyFees.add(ONCURB, l.burned, LABEL.oncurbBurned);
      dailyRevenue.add(ONCURB, l.burned, LABEL.oncurbBurned);
      dailyHoldersRevenue.add(ONCURB, l.burned, LABEL.oncurbBurned);
    }
  }

  return { dailyFees, dailyRevenue, dailyProtocolRevenue, dailyHoldersRevenue, dailySupplySideRevenue };
};

const methodology = {
  Fees: "Trading fees on coins launched through On Curb (1% base plus the hook's capped opening / after-hours fees, collected by the factory in the pair currency), referral fees, and the LP fees of the platform token's own pool.",
  Revenue: "The 10% $ONCURB buy-and-burn and 15% operations shares of launched-coin fees, referral fees paid to On Curb, and all fees of the $ONCURB pool.",
  ProtocolRevenue: "15% operations share of launched-coin fees, referral fees paid to On Curb's wallet, the weekly drop fund and $CLOSED buy-back shares of the $ONCURB pool fees.",
  HoldersRevenue: "10% of launched-coin fees buy and burn $ONCURB, two thirds of the $ONCURB pool's ETH fees (after 2%) buy and burn $ONCURB, and the pool's $ONCURB-side fees are burned.",
  SupplySideRevenue: "70% of launched-coin fees to each coin's creator, 5% to a bid wall for that coin, and referral fees paid to outside referrers.",
};

const breakdownMethodology = {
  Fees: {
    [LABEL.creator]: "70% of a launched coin's pair-currency fees (CurbFactory CREATOR_BPS).",
    [LABEL.buyback]: "10% of a launched coin's pair-currency fees, sent to the $ONCURB buy-and-burn sink (OPEN24_BPS).",
    [LABEL.ops]: "15% of a launched coin's pair-currency fees, to On Curb operations (OPS_BPS).",
    [LABEL.wall]: "5% of a launched coin's pair-currency fees, kept as buy orders below that coin's price.",
    [LABEL.refOps]: "A tenth of the LP fee on trades referred by On Curb's own wallet (the site's default referrer).",
    [LABEL.refOther]: "A tenth of the LP fee on trades referred by other wallets.",
    [LABEL.oncurbPool]: "ETH fees of the $ONCURB pool (plain Uniswap v4, 1%), collected by OncurbLaunch.",
    [LABEL.oncurbBurned]: "$ONCURB-side fees of the $ONCURB pool, burned by OncurbLaunch.",
  },
  Revenue: {
    [LABEL.buyback]: "Launched-coin buy-back share of $ONCURB.",
    [LABEL.ops]: "Launched-coin operations share.",
    [LABEL.refOps]: "Referral fees paid to On Curb's own wallet.",
    [LABEL.oncurbPool]: "All ETH fees of the $ONCURB pool.",
    [LABEL.oncurbBurned]: "$ONCURB-side fees of the $ONCURB pool, burned.",
  },
  ProtocolRevenue: {
    [LABEL.ops]: "15% of launched-coin pair-currency fees.",
    [LABEL.refOps]: "Referral fees paid to On Curb's own wallet.",
    [LABEL.drops]: "One third of the $ONCURB pool's ETH fees after 2%, to the weekly user drop fund.",
    [LABEL.closed]: "2% of the $ONCURB pool's ETH fees, to the $CLOSED buy-and-burn sink.",
  },
  HoldersRevenue: {
    [LABEL.buyback]: "Launched-coin fees and $ONCURB pool fees that buy and burn $ONCURB.",
    [LABEL.oncurbBurned]: "$ONCURB-side fees of the $ONCURB pool, burned.",
  },
  SupplySideRevenue: {
    [LABEL.creator]: "70% of launched-coin pair-currency fees to each coin's creator.",
    [LABEL.wall]: "5% of launched-coin pair-currency fees kept as a bid wall for that coin.",
    [LABEL.refOther]: "Referral fees paid to outside referrers.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  methodology,
  breakdownMethodology,
  adapter: {
    [CHAIN.ROBINHOOD]: {
      fetch,
      start: "2026-12-09", // CurbFactory deployed 2026-12-09 (block 133578557)
    },
  },
};

export default adapter;
