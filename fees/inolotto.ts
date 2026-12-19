import ADDRESSES from "../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// LotteryFactoryV4: create() is permissionless, so every lottery is discovered from its Created events
const FACTORY = "0xa8Fd975fD30228149B29be8618434Db36a150CD6";
const FACTORY_DEPLOY_BLOCK = 105978687;

const CREATED =
  "event Created(address indexed lottery, address indexed owner, address indexed rewardToken, address implementation, string name)";
const PURCHASED =
  "event Purchased(uint64 indexed round, address indexed buyer, address asset, uint256 amount, uint256 firstTicket, uint32[] numbers)";
const GET_ROUND =
  "function getRound(uint64 id) view returns ((uint8 state, uint64 start, uint64 end, uint64 beaconRound, uint64 deadline, uint128 priceUsdc, uint16 feeBps, uint16 futureBps, uint16 ownerBps, address treasury, uint256 tickets, uint256 prize, uint256 openingJackpot, uint256 croReceipts, uint256 usdcReceipts, uint256 outstanding, uint32 finalNumber, uint16[6] weights, uint256[6] winners, uint256[6] payout, uint256 ticketRewardQuote) r)";
const OWNER = "function owner() view returns (address)";
const POLICY = "function policy() view returns (address)";
const POLICY_GAS = "function gas() view returns (address tank, uint256 gasUsdc)";

const BPS = 10000n;

const METRIC = {
  GAS: "Draw Automation Fees",
  PLATFORM: "Ticket Fees",
  OWNER: "Lottery Owner Fees",
  OWNER_TO_CREATORS: "Lottery Owner Fees To Creators",
} as const;

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const created = await options.getLogs({ target: FACTORY, eventAbi: CREATED, fromBlock: FACTORY_DEPLOY_BLOCK, cacheInCloud: true });
  const lotteries: string[] = created.map((log: any) => log.lottery);
  const purchaseLogs: any[][] = await options.getLogs({ targets: lotteries, eventAbi: PURCHASED, flatten: false });
  const purchases = purchaseLogs.flatMap((logs, i) => logs.map((log: any) => ({ ...log, lottery: lotteries[i] })));

  if (purchases.length) {
    const policy = await options.api.call({ target: FACTORY, abi: POLICY });
    const { gasUsdc } = await options.api.call({ target: policy, abi: POLICY_GAS });
    const rounds = await options.api.multiCall({ abi: GET_ROUND, calls: purchases.map(({ lottery, round }) => ({ target: lottery, params: [round] })) });
    const owners = await options.api.multiCall({ abi: OWNER, calls: purchases.map(({ lottery }) => lottery) });

    purchases.forEach(({ asset, amount }, i) => {
      const round = rounds[i];
      // LotteryV4._allocate: the robot's per-ticket share comes off first, then feeBps and ownerBps apply to the rest
      const paid = BigInt(amount);
      const gas = (paid * BigInt(gasUsdc)) / BigInt(round.priceUsdc);
      const platformFee = ((paid - gas) * BigInt(round.feeBps)) / BPS;
      const ownerFee = ((paid - gas) * BigInt(round.ownerBps)) / BPS;
      // buyCro wraps native CRO and logs the zero address
      const token = asset === ADDRESSES.null ? ADDRESSES.cronos.WCRO_1 : asset;

      dailyFees.add(token, gas, METRIC.GAS);
      dailyFees.add(token, platformFee, METRIC.PLATFORM);
      dailyFees.add(token, ownerFee, METRIC.OWNER);
      dailyRevenue.add(token, gas, METRIC.GAS);
      dailyRevenue.add(token, platformFee, METRIC.PLATFORM);
      if (owners[i].toLowerCase() === round.treasury.toLowerCase()) dailyRevenue.add(token, ownerFee, METRIC.OWNER);
      else dailySupplySideRevenue.add(token, ownerFee, METRIC.OWNER_TO_CREATORS);
    });
  }

  return {
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
    dailySupplySideRevenue,
  };
};

const methodology = {
  Fees: "Commission taken from every lottery ticket: a fixed per-ticket share that pays for running the draws, then the platform fee and the lottery owner's share of the rest. The part of each ticket that buys the reward token for prizes goes back to players and is not counted.",
  UserFees: "The full commission, paid by ticket buyers inside the ticket price.",
  Revenue: "The draw automation share and the platform fee on every lottery, plus the lottery owner's share on lotteries owned by the InoLotto treasury.",
  ProtocolRevenue: "The draw automation share and the platform fee on every lottery, plus the lottery owner's share on lotteries owned by the InoLotto treasury, all paid to InoLotto wallets.",
  SupplySideRevenue: "The lottery owner's share on lotteries created and owned by third parties.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.GAS]: "Fixed per-ticket share, set by the lottery policy, that funds the robot running the draws.",
    [METRIC.PLATFORM]: "Platform commission (the round's feeBps) on the ticket payment left after the draw automation share.",
    [METRIC.OWNER]: "Lottery owner's share (the round's ownerBps) on the ticket payment left after the draw automation share.",
  },
  UserFees: {
    [METRIC.GAS]: "Paid by ticket buyers inside the ticket price.",
    [METRIC.PLATFORM]: "Paid by ticket buyers inside the ticket price.",
    [METRIC.OWNER]: "Paid by ticket buyers inside the ticket price.",
  },
  Revenue: {
    [METRIC.GAS]: "Draw automation share, paid to the InoLotto gas tank that runs the draws.",
    [METRIC.PLATFORM]: "Platform commission, paid to the InoLotto treasury.",
    [METRIC.OWNER]: "Lottery owner's share on lotteries owned by the InoLotto treasury.",
  },
  ProtocolRevenue: {
    [METRIC.GAS]: "Draw automation share, paid to the InoLotto gas tank that runs the draws.",
    [METRIC.PLATFORM]: "Platform commission, paid to the InoLotto treasury.",
    [METRIC.OWNER]: "Lottery owner's share on lotteries owned by the InoLotto treasury.",
  },
  SupplySideRevenue: {
    [METRIC.OWNER_TO_CREATORS]: "Lottery owner's share paid to third parties that created their own lottery.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.CRONOS],
  start: "2026-11-17",
  methodology,
  breakdownMethodology,
};

export default adapter;
