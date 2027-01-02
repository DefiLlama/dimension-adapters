import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";

// Contract source: github.com/Asset-Oracle-Labs/asset-oracle-backend (contracts/contracts), verified on each chain's explorer
const chainConfig: Record<string, { usdt: string; markets: string[]; exchange: string; quickRounds: string[]; proposalEscrow?: string; start: string }> = {
  [CHAIN.ASSETCHAIN]: {
    usdt: "0x26E490d30e73c36800788DC6d6315946C4BbEa24",
    markets: [
      "0xeEAdC533d97cC4A04c94863cad52b2b098D74c37", // Markets V6
      "0x334c3c70d2890b3A04e2841018697BA68177185b", // Markets V5
    ],
    exchange: "0xC02A2621Dae6E6599d69b0773f21890c828f8F37",
    quickRounds: [
      "0xb6Ada3E07991a5d0BcF0Ad1c21b54BAf5F2fBd5B", // BTC
      "0x24cad11c309Cf816981bc67ea5eb492f85291627", // ETH
      "0xf0cbE200De65e698B9A387cdF381faBB8a90E025", // GOLD
      "0x834CE3abbe3904B4364B21Af6831198B00DA085e", // SOL
      "0x981083bB808eb2e777aB3F38887279B02604d94a", // BNB
    ],
    proposalEscrow: "0x2bbccEF5F5Ef886bD7b8024381dd3030933AA111",
    start: "2026-12-02",
  },
  [CHAIN.BSC]: {
    usdt: ADDRESSES.bsc.USDT,
    markets: ["0xeEAdC533d97cC4A04c94863cad52b2b098D74c37"],
    exchange: "0xC02A2621Dae6E6599d69b0773f21890c828f8F37",
    quickRounds: [],
    start: "2026-12-07",
  },
  [CHAIN.BASE]: {
    usdt: ADDRESSES.base.USDT,
    markets: ["0xA356e98F1fbCad37Cd02889a4107cD8657036D0F"],
    exchange: "0xdae4D9634cC8Aad285d7E10b896e8fAB2bF9458A",
    quickRounds: [],
    start: "2026-12-09",
  },
};

const EVENTS = {
  tradingFeesReleased: "event TradingFeesReleased(uint256 indexed marketId, uint256 amount)",
  creatorFeePaid: "event CreatorFeePaid(uint256 indexed marketId, address indexed creator, uint256 amount)",
  feesDistributed: "event FeesDistributed(uint256 indexed marketId, uint256 validatorAmount, uint256 treasuryAmount)",
  disputeBondForfeited: "event DisputeBondForfeited(uint256 indexed marketId, address indexed disputant, uint256 amount)",
  orderFilled: "event OrderFilled(uint256 indexed orderId, uint256 indexed marketId, address indexed taker, uint256 amount, uint256 paid, uint256 fee)",
  quickClaimed: "event Claimed(uint64 indexed round, address indexed account, uint256 payout, uint256 fee, bool refund)",
  proposalFeeReleased: "event ProposalFeeReleased(bytes32 indexed proposalId, address indexed payer, address indexed treasury, uint256 amount, address reviewer)",
};

const LABELS = {
  trading: "Trading Fees",
  tradingToTreasury: "Trading Fees To Treasury",
  tradingToCreators: "Trading Fees To Market Creators",
  settlement: "Settlement Fees",
  settlementToTreasury: "Settlement Fees To Treasury",
  settlementToValidators: "Settlement Fees To Validators",
  disputeBonds: "Forfeited Dispute Bonds",
  exchange: "Position Exchange Fees",
  quickRounds: "Quick Rounds Fees",
  proposals: "Market Proposal Fees",
};

const fetch = async (options: FetchOptions) => {
  const { chain, createBalances, getLogs } = options;
  const { usdt, markets, exchange, quickRounds, proposalEscrow } = chainConfig[chain];
  const dailyFees = createBalances();
  const dailyRevenue = createBalances();
  const dailySupplySideRevenue = createBalances();

  const [released, creatorPaid, distributed, forfeited, fills] = await Promise.all([
    getLogs({ targets: markets, eventAbi: EVENTS.tradingFeesReleased }),
    getLogs({ targets: markets, eventAbi: EVENTS.creatorFeePaid }),
    getLogs({ targets: markets, eventAbi: EVENTS.feesDistributed }),
    getLogs({ targets: markets, eventAbi: EVENTS.disputeBondForfeited }),
    getLogs({ target: exchange, eventAbi: EVENTS.orderFilled }),
  ]);

  released.forEach((e: any) => {
    dailyFees.add(usdt, e.amount, LABELS.trading);
    dailyRevenue.add(usdt, e.amount, LABELS.tradingToTreasury);
  });
  // TradingFeesReleased carries the gross fee; on V6 the creator's 20% is paid out of it
  creatorPaid.forEach((e: any) => {
    dailyRevenue.subtractToken(usdt, e.amount, LABELS.tradingToTreasury);
    dailySupplySideRevenue.add(usdt, e.amount, LABELS.tradingToCreators);
  });

  distributed.forEach((e: any) => {
    dailyFees.add(usdt, e.validatorAmount, LABELS.settlement);
    dailyFees.add(usdt, e.treasuryAmount, LABELS.settlement);
    dailySupplySideRevenue.add(usdt, e.validatorAmount, LABELS.settlementToValidators);
    dailyRevenue.add(usdt, e.treasuryAmount, LABELS.settlementToTreasury);
  });

  forfeited.forEach((e: any) => {
    dailyFees.add(usdt, e.amount, LABELS.disputeBonds);
    dailyRevenue.add(usdt, e.amount, LABELS.disputeBonds);
  });

  fills.forEach((e: any) => {
    dailyFees.add(usdt, e.fee, LABELS.exchange);
    dailyRevenue.add(usdt, e.fee, LABELS.exchange);
  });

  if (quickRounds.length) {
    const claims = await getLogs({ targets: quickRounds, eventAbi: EVENTS.quickClaimed });
    claims.forEach((e: any) => {
      if (e.refund) return;
      dailyFees.add(usdt, e.fee, LABELS.quickRounds);
      dailyRevenue.add(usdt, e.fee, LABELS.quickRounds);
    });
  }

  if (proposalEscrow) {
    const proposals = await getLogs({ target: proposalEscrow, eventAbi: EVENTS.proposalFeeReleased });
    proposals.forEach((e: any) => {
      dailyFees.add(usdt, e.amount, LABELS.proposals);
      dailyRevenue.add(usdt, e.amount, LABELS.proposals);
    });
  }

  return { dailyFees, dailyRevenue, dailySupplySideRevenue, dailyProtocolRevenue: dailyRevenue.clone() };
};

const methodology = {
  Fees: "1% trading fee on every stake, the settlement fee on winners' profit, forfeited dispute bonds, the position exchange fee on each fill, the Quick Rounds fee on winners' profit, and the fee for proposing a market once the proposal is approved.",
  Revenue: "The treasury's share: trading fees after the market creator's share, the treasury's part of settlement fees, forfeited dispute bonds, position exchange fees, Quick Rounds fees and market proposal fees.",
  SupplySideRevenue: "The market creator's share of trading fees and the validators' share of settlement fees.",
  ProtocolRevenue: "Trading fees after the market creator's share, the treasury's part of settlement fees, forfeited dispute bonds, position exchange fees, Quick Rounds fees and market proposal fees, all sent to the Asset Oracle treasury.",
};

const breakdownMethodology = {
  Fees: {
    [LABELS.trading]: "1% fee on every stake, recognised when the market closes with stakes on both sides.",
    [LABELS.settlement]: "Fee taken from winners' profit when a market settles.",
    [LABELS.disputeBonds]: "Bonds posted on disputes that were rejected.",
    [LABELS.exchange]: "Fee on each fill on the position exchange, where people buy and sell open positions.",
    [LABELS.quickRounds]: "Fee taken from winners' profit in five-minute Quick Rounds.",
    [LABELS.proposals]: "Fee paid to propose a new market, counted when the proposal is approved. Refunded fees are excluded.",
  },
  Revenue: {
    [LABELS.tradingToTreasury]: "Trading fees left for the treasury after the market creator's share.",
    [LABELS.settlementToTreasury]: "The treasury's part of settlement fees.",
    [LABELS.disputeBonds]: "Forfeited dispute bonds, all to the treasury.",
    [LABELS.exchange]: "Position exchange fees, all to the treasury.",
    [LABELS.quickRounds]: "Quick Rounds fees, all to the treasury.",
    [LABELS.proposals]: "Market proposal fees on approved proposals, all to the treasury.",
  },
  SupplySideRevenue: {
    [LABELS.tradingToCreators]: "The market creator's 20% share of trading fees.",
    [LABELS.settlementToValidators]: "The validators' share of settlement fees, paid to the wallets that confirm results.",
  },
  ProtocolRevenue: {
    [LABELS.tradingToTreasury]: "Trading fees left for the treasury after the market creator's share.",
    [LABELS.settlementToTreasury]: "The treasury's part of settlement fees.",
    [LABELS.disputeBonds]: "Forfeited dispute bonds, all to the treasury.",
    [LABELS.exchange]: "Position exchange fees, all to the treasury.",
    [LABELS.quickRounds]: "Quick Rounds fees, all to the treasury.",
    [LABELS.proposals]: "Market proposal fees on approved proposals, all to the treasury.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  methodology,
  breakdownMethodology,
};

export default adapter;
