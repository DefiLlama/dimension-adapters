import ADDRESSES from "../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

/**
 * InoLotto - lottery marketplace on Cronos by Kcalb Ltd.
 * https://inolotto.com
 *
 * Each lottery is its own draw contract that holds the reward token it pays to
 * winners. A ticket is a six-digit combination bought with CRO, WCRO or USDC at a
 * price quoted in USDC. Every ticket payment is split on-chain by the round's basis
 * points: feeBps to the platform, ownerBps to whoever runs that lottery, futureBps
 * to the next round's jackpot, and the rest to the current round's prize pool.
 *
 * Only feeBps + ownerBps leave the players: futureBps and the prize share stay in
 * the pools and are paid out to winners.
 */
const LOTTERIES = {
  ino: "0x61185B947AE741b5980225e1Eee03CA3182EDCb6",
  btc: "0x56F3Df29b6809Ac277a415B107353D119f4f27d0",
  cro: "0x62C308452Cf2F5Fc3989B16FbFC2D8Ddf2553156",
  xtc: "0x4d1538d35F0bc27c57Ee4f3B45aa2e2D9127763B",
  candy: "0x2Cf9568DD9CbDb34AD4F5f254166BA756602AD57",
} as const;

/** WCRO as the InoLotto contracts use it; buyCro wraps native CRO into it. */
const WCRO = "0x5C7F8A570d578ED84E63fdFA7b1eE72dEae1AE23";

const PURCHASED =
  "event Purchased(uint64 indexed round, address indexed buyer, address asset, uint256 amount, uint256 firstTicket, uint32[] numbers)";

const GET_ROUND =
  "function getRound(uint64 id) view returns ((uint8 state, uint64 start, uint64 end, uint64 beaconRound, uint64 deadline, uint128 priceUsdc, uint16 feeBps, uint16 futureBps, uint16 ownerBps, address treasury, uint256 tickets, uint256 prize, uint256 openingJackpot, uint256 croReceipts, uint256 usdcReceipts, uint256 outstanding, uint32 finalNumber, uint16[6] weights, uint256[6] winners, uint256[6] payout, uint256 ticketRewardQuote) r)";

const BPS = 10000n;

const METRIC = {
  PLATFORM: "Ticket Fees",
  OWNER: "Lottery Owner Fees",
} as const;

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();

  for (const target of Object.values(LOTTERIES)) {
    const purchases = await options.getLogs({ target, eventAbi: PURCHASED });
    if (!purchases.length) continue;

    // feeBps and ownerBps are fixed when a round opens, so read them per round.
    const rounds = [...new Set(purchases.map(({ round }: any) => String(round)))];
    const configs = await options.api.multiCall({
      target,
      abi: GET_ROUND,
      calls: rounds.map((id) => ({ params: [id] })),
    });
    const bpsByRound = new Map<string, { fee: bigint; owner: bigint }>(
      rounds.map((id, i) => [
        id,
        { fee: BigInt(configs[i].feeBps), owner: BigInt(configs[i].ownerBps) },
      ])
    );

    for (const { round, asset, amount } of purchases) {
      const bps = bpsByRound.get(String(round));
      if (!bps) throw new Error(`InoLotto round ${round} of ${target} has no config`);

      const paid = BigInt(amount);
      // A native-CRO purchase is wrapped by the contract, so the zero address means WCRO.
      const token = asset.toLowerCase() === ADDRESSES.null ? WCRO : asset;

      dailyFees.add(token, (paid * bps.fee) / BPS, METRIC.PLATFORM);
      dailyFees.add(token, (paid * bps.owner) / BPS, METRIC.OWNER);
    }
  }

  /**
   * The five lotteries above are InoLotto's own, and every one of them pays both
   * shares to the same treasury, 0x5D361fA897042E0D4Ee0C0AF09D8d57fA054d963, so
   * there is no third party to pay. A community-run lottery would send ownerBps to
   * that community instead; none exists on-chain yet, and one would be added here as
   * supply-side revenue.
   */
  return {
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue: dailyFees.clone(),
    dailyProtocolRevenue: dailyFees.clone(),
    dailySupplySideRevenue: 0,
  };
};

const methodology = {
  Fees: "The commission taken out of every ticket payment: the platform share (feeBps) plus the lottery owner share (ownerBps), read from each round on-chain. The share that funds the current prize pool and the share rolled into the next jackpot stay with the players and are not counted.",
  UserFees: "Players pay the whole commission in the ticket price.",
  Revenue: "InoLotto keeps both shares: all five lotteries are its own and pay into a single treasury.",
  ProtocolRevenue: "Both shares reach the InoLotto treasury.",
  SupplySideRevenue: "No supply side: no community-run lottery exists on-chain yet, so no ownerBps share leaves the protocol.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.PLATFORM]: "The platform share of each ticket payment (feeBps of the round).",
    [METRIC.OWNER]: "The share paid to whoever runs the lottery (ownerBps of the round).",
  },
  UserFees: {
    [METRIC.PLATFORM]: "Paid by the ticket buyer.",
    [METRIC.OWNER]: "Paid by the ticket buyer.",
  },
  Revenue: {
    [METRIC.PLATFORM]: "Kept by InoLotto.",
    [METRIC.OWNER]: "Kept by InoLotto, which runs all five lotteries.",
  },
  ProtocolRevenue: {
    [METRIC.PLATFORM]: "Sent to the InoLotto treasury.",
    [METRIC.OWNER]: "Sent to the InoLotto treasury.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.CRONOS],
  start: "2026-11-17", // first round opened, 2026-11-17 03:45 UTC
  methodology,
  breakdownMethodology,
};

export default adapter;
