import ADDRESSES from "../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// LotteryFactoryV4: create() is permissionless and the factory keeps no list of lotteries, only the isLottery mapping.
// Ticket sales are read by event signature across the chain, then the contracts that emitted them are checked
// against that mapping, so no history of Created events is needed.
const FACTORY = "0xa8Fd975fD30228149B29be8618434Db36a150CD6";

const PURCHASED =
  "event Purchased(uint64 indexed round, address indexed buyer, address asset, uint256 amount, uint256 firstTicket, uint32[] numbers)";
const IS_LOTTERY = "function isLottery(address) view returns (bool)";
const GET_ROUND =
  "function getRound(uint64 id) view returns ((uint8 state, uint64 start, uint64 end, uint64 beaconRound, uint64 deadline, uint128 priceUsdc, uint16 feeBps, uint16 futureBps, uint16 ownerBps, address treasury, uint256 tickets, uint256 prize, uint256 openingJackpot, uint256 croReceipts, uint256 usdcReceipts, uint256 outstanding, uint32 finalNumber, uint16[6] weights, uint256[6] winners, uint256[6] payout, uint256 ticketRewardQuote) r)";
const OWNER = "function owner() view returns (address)";
const POLICY = "function policy() view returns (address)";
const POLICY_GAS = "function gas() view returns (address tank, uint256 gasUsdc)";

const BPS = 10000n;

const METRIC = {
  TICKET_FEES: "Ticket Fees",
  GAS: "Draw Automation Fees",
  PLATFORM: "Platform Fees",
  OWNER: "Lottery Owner Fees",
  OWNER_TO_CREATORS: "Lottery Owner Fees To Creators",
} as const;

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  // Cronos RPCs cap eth_getLogs at 2,000 blocks and the sdk pads each request by a few blocks, 1,900 keeps it under the cap
  const logs: any[] = await options.getLogs({ noTarget: true, eventAbi: PURCHASED, entireLog: true, parseLog: true, maxBlockRange: 1900 });

  if (logs.length) {
    // anyone can deploy a contract that emits the same event, only the ones the factory registered are counted
    const emitters = [...new Set(logs.map((log) => log.address.toLowerCase()))];
    const registered = await options.api.multiCall({ target: FACTORY, abi: IS_LOTTERY, calls: emitters });
    const lotteries = emitters.filter((_, i) => registered[i] === true);
    const lotterySet = new Set(lotteries);
    const purchases = logs.filter((log) => lotterySet.has(log.address.toLowerCase()));

    if (purchases.length) {
      // one getRound call per lottery round sold in the window, not one per ticket purchase
      const roundCalls = [...new Set(purchases.map((log) => `${log.address.toLowerCase()}-${log.args.round}`))].map((key) => {
        const [target, round] = key.split("-");
        return { key, target, params: [round] };
      });

      const policy = await options.api.call({ target: FACTORY, abi: POLICY });
      const { gasUsdc } = await options.api.call({ target: policy, abi: POLICY_GAS });
      const roundResults = await options.api.multiCall({ abi: GET_ROUND, calls: roundCalls.map(({ target, params }) => ({ target, params })) });
      const ownerResults = await options.api.multiCall({ abi: OWNER, calls: lotteries });

      const rounds: Record<string, any> = {};
      roundCalls.forEach(({ key }, i) => (rounds[key] = roundResults[i]));
      const owners: Record<string, string> = {};
      lotteries.forEach((lottery, i) => (owners[lottery] = ownerResults[i]));

      purchases.forEach((log) => {
        const lottery = log.address.toLowerCase();
        const { asset, amount } = log.args;
        const round = rounds[`${lottery}-${log.args.round}`];
        const owner = owners[lottery];

        // LotteryV4._allocate: the robot's per-ticket share comes off first, then feeBps and ownerBps apply to the rest
        const paid = BigInt(amount);
        const gas = (paid * BigInt(gasUsdc)) / BigInt(round.priceUsdc);
        const platformFee = ((paid - gas) * BigInt(round.feeBps)) / BPS;
        const ownerFee = ((paid - gas) * BigInt(round.ownerBps)) / BPS;
        // buyCro wraps native CRO and logs the zero address
        const token = asset === ADDRESSES.null ? ADDRESSES.cronos.WCRO_1 : asset;

        dailyFees.add(token, gas + platformFee + ownerFee, METRIC.TICKET_FEES);
        dailyRevenue.add(token, gas, METRIC.GAS);
        dailyRevenue.add(token, platformFee, METRIC.PLATFORM);
        if (owner.toLowerCase() === round.treasury.toLowerCase()) dailyRevenue.add(token, ownerFee, METRIC.OWNER);
        else dailySupplySideRevenue.add(token, ownerFee, METRIC.OWNER_TO_CREATORS);
      });
    }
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
    [METRIC.TICKET_FEES]: "Commission on each ticket: the draw automation share, the platform fee (the round's feeBps) and the lottery owner's share (the round's ownerBps).",
  },
  UserFees: {
    [METRIC.TICKET_FEES]: "Paid by ticket buyers inside the ticket price.",
  },
  Revenue: {
    [METRIC.GAS]: "Fixed per-ticket share, set by the lottery policy, paid to the InoLotto gas tank that runs the draws.",
    [METRIC.PLATFORM]: "Platform commission (the round's feeBps) on the ticket payment left after the draw automation share, paid to the InoLotto treasury.",
    [METRIC.OWNER]: "Lottery owner's share (the round's ownerBps) on lotteries owned by the InoLotto treasury.",
  },
  ProtocolRevenue: {
    [METRIC.GAS]: "Draw automation share, paid to the InoLotto gas tank.",
    [METRIC.PLATFORM]: "Platform commission, paid to the InoLotto treasury.",
    [METRIC.OWNER]: "Lottery owner's share on lotteries owned by the InoLotto treasury, paid to the treasury.",
  },
  SupplySideRevenue: {
    [METRIC.OWNER_TO_CREATORS]: "Lottery owner's share (the round's ownerBps) paid to third parties that created their own lottery.",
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
