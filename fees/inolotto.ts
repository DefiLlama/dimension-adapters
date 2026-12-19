import ADDRESSES from "../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

/**
 * InoLotto - lottery marketplace on Cronos by Kcalb Ltd.
 * https://inolotto.com
 *
 * Each lottery is its own draw contract that holds the reward token it pays to
 * winners. A ticket is a six-digit combination bought with CRO, WCRO or USDC at a
 * price quoted in USDC. LotteryV4._allocate splits every ticket payment on-chain,
 * in this order: a fixed share to the robot that runs the draws, then feeBps to the
 * platform and ownerBps to whoever runs that lottery, both taken from what is left,
 * and the remainder buys back the reward token the winners are paid in.
 *
 * The robot's share, feeBps and ownerBps are the three that leave the players; the
 * buyback share funds the prizes and is not counted.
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

/** The lottery reads the robot's share from the policy it points at. */
const POLICY = "function POLICY() view returns (address)";
const POLICY_GAS = "function gas() view returns (address tank, uint256 gasUsdc)";

const BPS = 10000n;

const METRIC = {
  GAS: "Draw Automation Fees",
  PLATFORM: "Ticket Fees",
  OWNER: "Lottery Owner Fees",
} as const;

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();

  for (const target of Object.values(LOTTERIES)) {
    const purchases = await options.getLogs({ target, eventAbi: PURCHASED });
    if (!purchases.length) continue;

    /**
     * priceUsdc, feeBps and ownerBps are fixed when a round opens, so they are read
     * per round, at the end of the window: a round that opened inside the window does
     * not exist yet at its first block.
     */
    const rounds = [...new Set(purchases.map(({ round }: any) => String(round)))];
    const [configs, policy] = await Promise.all([
      options.api.multiCall({
        target,
        abi: GET_ROUND,
        calls: rounds.map((id) => ({ params: [id] })),
      }),
      options.api.call({ target, abi: POLICY }),
    ]);
    /**
     * The robot's share is set by governance on the policy, not per round, and is
     * rarely changed. It is read at the window's opening block so that a change made
     * inside the window is not applied to the tickets bought before it.
     */
    const { gasUsdc } = await options.fromApi.call({ target: policy, abi: POLICY_GAS });

    const configByRound = new Map<string, { fee: bigint; owner: bigint; price: bigint }>(
      rounds.map((id, i) => [
        id,
        {
          fee: BigInt(configs[i].feeBps),
          owner: BigInt(configs[i].ownerBps),
          price: BigInt(configs[i].priceUsdc),
        },
      ])
    );

    for (const { round, asset, amount } of purchases) {
      const config = configByRound.get(String(round));
      if (!config) throw new Error(`InoLotto round ${round} of ${target} has no config`);

      const paid = BigInt(amount);
      // A native-CRO purchase is wrapped by the contract, so the zero address means WCRO.
      const token = asset.toLowerCase() === ADDRESSES.null ? WCRO : asset;

      /**
       * LotteryV4._allocate takes the robot's share off the top, pro-rated from the
       * USDC ticket price into whichever asset was paid, and only then applies feeBps
       * and ownerBps to what is left. Applying them to the whole payment overstates
       * both shares, so the same order is followed here.
       */
      const gas = (paid * BigInt(gasUsdc)) / config.price;
      const net = paid - gas;

      dailyFees.add(token, gas, METRIC.GAS);
      dailyFees.add(token, (net * config.fee) / BPS, METRIC.PLATFORM);
      dailyFees.add(token, (net * config.owner) / BPS, METRIC.OWNER);
    }
  }

  /**
   * The five lotteries above are InoLotto's own, and every round that has sold a
   * ticket pays both bps shares to the same treasury,
   * 0x5D361fA897042E0D4Ee0C0AF09D8d57fA054d963, so there is no third party to pay.
   * The robot's share is credited to InoLotto's own automation wallet, which pays
   * the gas of the draws. A community-run lottery would send ownerBps to that
   * community instead; none exists on-chain yet, and one would be added here as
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
  Fees: "The commission taken out of every ticket payment: a fixed share that pays the gas of the draws, then the platform share (feeBps) and the lottery owner share (ownerBps) taken from what is left, all three read from the contracts round by round. The share that buys the reward token the winners are paid in stays with the players and is not counted.",
  UserFees: "Players pay the whole commission in the ticket price.",
  Revenue: "InoLotto keeps all three shares: all five lotteries are its own, the two bps shares pay into a single treasury and the gas share into its own automation wallet.",
  ProtocolRevenue: "All three shares reach wallets InoLotto controls.",
  SupplySideRevenue: "No supply side: no community-run lottery exists on-chain yet, so no ownerBps share leaves the protocol.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.GAS]: "The fixed share of each ticket that funds the robot running the draws, taken before the two bps shares.",
    [METRIC.PLATFORM]: "The platform share of what is left of a ticket payment (feeBps of the round).",
    [METRIC.OWNER]: "The share paid to whoever runs the lottery (ownerBps of the round).",
  },
  UserFees: {
    [METRIC.GAS]: "Paid by the ticket buyer, inside the ticket price.",
    [METRIC.PLATFORM]: "Paid by the ticket buyer.",
    [METRIC.OWNER]: "Paid by the ticket buyer.",
  },
  Revenue: {
    [METRIC.GAS]: "Kept by InoLotto to pay the gas of its draws.",
    [METRIC.PLATFORM]: "Kept by InoLotto.",
    [METRIC.OWNER]: "Kept by InoLotto, which runs all five lotteries.",
  },
  ProtocolRevenue: {
    [METRIC.GAS]: "Credited to the InoLotto automation wallet.",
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
