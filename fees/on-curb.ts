import ADDRESSES from "../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";

// contract sources verified on Sourcify (chain 4663)
const CURB_FACTORY = "0x27fA2d9323a9C5Bdcdd502f73D30731396A39Db8";
const ONCURB_LAUNCH = "0x4Bca5f055c24d5Ef82f2a9f9289F47D72396Ff02"; // holds the locked liquidity of the $ONCURB/ETH pool
const ONCURB = "0x2b7e24cF12070E1A5abfd5cbE2edDe51E529A2Ec";
const OPS = "0xAAE27Aabe3EbCf57dd5C98E3CA8e09d43BFcF052"; // CurbFactory.ops(), also the site's default referrer

// CurbFactory constants CREATOR_BPS, OPEN24_BPS, OPS_BPS; the 5% rest goes to the $ONCURB buyback once a shop has MAX_WALLS bid walls
const CREATOR_SHARE = 0.7;
const ONCURB_BUYBACK_SHARE = 0.1;
const OPS_SHARE = 0.15;
const BID_WALL_SHARE = 0.05;
const MAX_WALLS = 16;

// CreatorSplit 0xB23A7ebb38AF1A698066055A935CB457Ee1A45B2: CLOSED_BPS 200, the rest in thirds (two buy and burn $ONCURB, one buys $ONCURB for user drops)
const CLOSED_SHARE = 0.02;
const ONCURB_BURN_SHARE = (1 - CLOSED_SHARE) * 2 / 3;
const USER_DROPS_SHARE = (1 - CLOSED_SHARE) / 3;

const LABEL = {
  referralFees: "Referral Fees",
  oncurbPoolFees: "ONCURB Pool Swap Fees",
  operations: "Swap Fees To Operations",
  bidWall: "Swap Fees To Coin Bid Walls",
  referralsToOnCurb: "Referral Fees To On Curb",
  referralsToReferrers: "Referral Fees To Referrers",
  userDrops: "ONCURB Drops To Users",
  closedBuyback: "CLOSED Buy And Burn",
  oncurbBurned: "ONCURB Fees Burned",
};

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const toSupplySide = (token: string, amount: number | string, label: string) => dailySupplySideRevenue.add(token, amount, label);
  const toProtocol = (token: string, amount: number | string, label: string) => {
    dailyRevenue.add(token, amount, label);
    dailyProtocolRevenue.add(token, amount, label);
  };
  const toHolders = (token: string, amount: number | string, label: string) => {
    dailyRevenue.add(token, amount, label);
    dailyHoldersRevenue.add(token, amount, label);
  };

  const collected = await options.getLogs({
    target: CURB_FACTORY,
    eventAbi: "event Collected(bytes32 indexed id, uint256 pairFees, uint256 tokenFees, uint256 tokenBurned)",
  });
  const shopIds = [...new Set(collected.map((log: any) => log.id as string))];
  const shops = await options.api.multiCall({
    target: CURB_FACTORY,
    abi: "function shops(bytes32) view returns (address creator, address feeRecipient, bool recipientLocked, address token, address pair, uint256 wallReserve)",
    calls: shopIds,
  });
  const ranges = await options.api.multiCall({
    target: CURB_FACTORY,
    abi: "function rangesOf(bytes32) view returns (tuple(int24 lower, int24 upper)[])",
    calls: shopIds,
  });
  const shopById: Record<string, { pair: string; wallsFull: boolean }> = {};
  shopIds.forEach((id, i) => { shopById[id] = { pair: shops[i].pair, wallsFull: ranges[i].length > MAX_WALLS }; });

  for (const { id, pairFees } of collected) {
    const { pair, wallsFull } = shopById[id];
    const fees = Number(pairFees);
    dailyFees.add(pair, fees, METRIC.SWAP_FEES);
    toSupplySide(pair, fees * CREATOR_SHARE, METRIC.CREATOR_FEES);
    toProtocol(pair, fees * OPS_SHARE, LABEL.operations);
    toHolders(pair, fees * (wallsFull ? ONCURB_BUYBACK_SHARE + BID_WALL_SHARE : ONCURB_BUYBACK_SHARE), METRIC.TOKEN_BUY_BACK);
    if (!wallsFull) toSupplySide(pair, fees * BID_WALL_SHARE, LABEL.bidWall);
  }

  const referrals = await options.getLogs({
    target: CURB_FACTORY,
    eventAbi: "event Referred(bytes32 indexed id, address indexed referrer, address currency, uint256 amount)",
  });
  for (const { referrer, currency, amount } of referrals) {
    dailyFees.add(currency, amount, LABEL.referralFees);
    if (referrer.toLowerCase() === OPS.toLowerCase()) toProtocol(currency, amount, LABEL.referralsToOnCurb);
    else toSupplySide(currency, amount, LABEL.referralsToReferrers);
  }

  const oncurbPoolCollects = await options.getLogs({
    target: ONCURB_LAUNCH,
    eventAbi: "event FeesCollected(uint256 eth, uint256 burned)",
  });
  for (const { eth, burned } of oncurbPoolCollects) {
    const ethFees = Number(eth);
    dailyFees.add(ADDRESSES.null, ethFees, LABEL.oncurbPoolFees);
    toHolders(ADDRESSES.null, ethFees * ONCURB_BURN_SHARE, METRIC.TOKEN_BUY_BACK);
    toSupplySide(ADDRESSES.null, ethFees * USER_DROPS_SHARE, LABEL.userDrops);
    toSupplySide(ADDRESSES.null, ethFees * CLOSED_SHARE, LABEL.closedBuyback);

    dailyFees.add(ONCURB, burned, LABEL.oncurbPoolFees);
    toHolders(ONCURB, burned, LABEL.oncurbBurned);
  }

  return { dailyFees, dailyRevenue, dailyProtocolRevenue, dailyHoldersRevenue, dailySupplySideRevenue };
};

const methodology = {
  Fees: "Swap fees on coins launched through On Curb (1% base plus the hook's opening / after-hours fees, paid in the pair currency), the referral share of those fees, and the swap fees of the $ONCURB/ETH pool, whose liquidity On Curb holds locked. Fees taken in a launched coin itself are not counted.",
  Revenue: "15% operations and 10% $ONCURB buy-and-burn shares of launched-coin fees (plus the 5% bid-wall share once a coin has 16 walls), referral fees paid to On Curb, two thirds of the $ONCURB pool's ETH fees after 2%, and its $ONCURB-side fees, which are burned.",
  ProtocolRevenue: "15% operations share of launched-coin fees and referral fees paid to On Curb's operations wallet.",
  HoldersRevenue: "Launched-coin and $ONCURB pool fees that buy and burn $ONCURB, and the $ONCURB pool's $ONCURB-side fees, which are burned.",
  SupplySideRevenue: "70% of launched-coin fees to each coin's creator, 5% to that coin's bid wall, referral fees paid to other referrers, one third of the $ONCURB pool's ETH fees after 2% buying $ONCURB airdropped to users, and 2% buying and burning $CLOSED.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.SWAP_FEES]: "Pair-currency swap fees of coins launched through On Curb, collected by CurbFactory.",
    [LABEL.referralFees]: "A tenth of the liquidity fee on referred trades, paid to the referrer instead of the pool.",
    [LABEL.oncurbPoolFees]: "Swap fees of the $ONCURB/ETH pool (plain Uniswap v4, 1%), collected by OncurbLaunch.",
  },
  Revenue: {
    [LABEL.operations]: "15% of launched-coin fees to On Curb operations.",
    [LABEL.referralsToOnCurb]: "Referral fees on trades referred by On Curb's operations wallet (the site's default referrer).",
    [METRIC.TOKEN_BUY_BACK]: "10% of launched-coin fees (15% once the coin has 16 bid walls) and two thirds of the $ONCURB pool's ETH fees after 2%, spent buying and burning $ONCURB.",
    [LABEL.oncurbBurned]: "$ONCURB-side fees of the $ONCURB pool, burned by OncurbLaunch.",
  },
  ProtocolRevenue: {
    [LABEL.operations]: "15% of launched-coin fees to On Curb operations.",
    [LABEL.referralsToOnCurb]: "Referral fees on trades referred by On Curb's operations wallet.",
  },
  HoldersRevenue: {
    [METRIC.TOKEN_BUY_BACK]: "Launched-coin and $ONCURB pool fees spent buying and burning $ONCURB.",
    [LABEL.oncurbBurned]: "$ONCURB-side fees of the $ONCURB pool, burned by OncurbLaunch.",
  },
  SupplySideRevenue: {
    [METRIC.CREATOR_FEES]: "70% of launched-coin fees to each coin's creator.",
    [LABEL.bidWall]: "5% of launched-coin fees added as buy liquidity for that coin, until it has 16 bid walls.",
    [LABEL.referralsToReferrers]: "Referral fees on trades referred by wallets other than On Curb's.",
    [LABEL.userDrops]: "One third of the $ONCURB pool's ETH fees after 2%, sent to the DropFund, which buys $ONCURB and airdrops it to users.",
    [LABEL.closedBuyback]: "2% of the $ONCURB pool's ETH fees, spent buying and burning $CLOSED, a separate token.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  doublecounted: true, // the $ONCURB pool is a plain Uniswap v4 pool and the shops' pools are Uniswap v4 hook pools, both tracked by uniswap-v4
  methodology,
  breakdownMethodology,
  adapter: {
    [CHAIN.ROBINHOOD]: {
      fetch,
      start: "2026-12-09",
    },
  },
};

export default adapter;
