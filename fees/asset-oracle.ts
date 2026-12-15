import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// Asset Oracle: prediction markets with on-chain settlement (https://assetoracleapp.xyz).
// Every stake, fee and payout is in USDT. Fee events below come from the contracts' own source
// (github.com/Asset-Oracle-Labs/asset-oracle-backend, contracts/contracts).

type ChainConfig = {
  usdt: string;
  markets: string[];        // market managers (V6, and V5 on Asset Chain)
  exchange: string;         // position exchange
  quickRounds: string[];    // five-minute UP/DOWN rounds, one contract per asset
};

const config: Record<string, ChainConfig> = {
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
  },
  [CHAIN.BSC]: {
    usdt: "0x55d398326f99059fF775485246999027B3197955",
    markets: ["0xeEAdC533d97cC4A04c94863cad52b2b098D74c37"],
    exchange: "0xC02A2621Dae6E6599d69b0773f21890c828f8F37",
    quickRounds: [],
  },
  [CHAIN.BASE]: {
    usdt: "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2",
    markets: ["0xA356e98F1fbCad37Cd02889a4107cD8657036D0F"],
    exchange: "0xdae4D9634cC8Aad285d7E10b896e8fAB2bF9458A",
    quickRounds: [],
  },
};

const EVENTS = {
  tradingFeesReleased: "event TradingFeesReleased(uint256 indexed marketId, uint256 amount)",
  creatorFeePaid: "event CreatorFeePaid(uint256 indexed marketId, address indexed creator, uint256 amount)",
  feesDistributed: "event FeesDistributed(uint256 indexed marketId, uint256 validatorAmount, uint256 treasuryAmount)",
  disputeBondForfeited: "event DisputeBondForfeited(uint256 indexed marketId, address indexed disputant, uint256 amount)",
  orderFilled: "event OrderFilled(uint256 indexed orderId, uint256 indexed marketId, address indexed taker, uint256 amount, uint256 paid, uint256 fee)",
  quickClaimed: "event Claimed(uint64 indexed round, address indexed account, uint256 payout, uint256 fee, bool refund)",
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
};

const fetch = async (options: FetchOptions) => {
  const { chain, createBalances, getLogs } = options;
  const { usdt, markets, exchange, quickRounds } = config[chain];
  const dailyFees = createBalances();
  const dailyRevenue = createBalances();
  const dailySupplySideRevenue = createBalances();

  const [released, creator, distributed, forfeited] = await Promise.all([
    getLogs({ targets: markets, eventAbi: EVENTS.tradingFeesReleased }),
    getLogs({ targets: markets, eventAbi: EVENTS.creatorFeePaid }),
    getLogs({ targets: markets, eventAbi: EVENTS.feesDistributed }),
    getLogs({ targets: markets, eventAbi: EVENTS.disputeBondForfeited }),
  ]);

  // 1% fee on every stake, released when a market closes with stakes on both sides.
  // On V6 the market creator's share is paid first (CreatorFeePaid); TradingFeesReleased is what is left for the treasury.
  released.forEach((e: any) => {
    dailyFees.add(usdt, e.amount, LABELS.trading);
    dailyRevenue.add(usdt, e.amount, LABELS.tradingToTreasury);
  });
  creator.forEach((e: any) => {
    dailyFees.add(usdt, e.amount, LABELS.trading);
    dailySupplySideRevenue.add(usdt, e.amount, LABELS.tradingToCreators);
  });

  // Settlement fee on winners' profit, split between the validators who confirm results and the treasury.
  distributed.forEach((e: any) => {
    dailyFees.add(usdt, e.validatorAmount, LABELS.settlement);
    dailyFees.add(usdt, e.treasuryAmount, LABELS.settlement);
    dailySupplySideRevenue.add(usdt, e.validatorAmount, LABELS.settlementToValidators);
    dailyRevenue.add(usdt, e.treasuryAmount, LABELS.settlementToTreasury);
  });

  // Bonds from disputes that were rejected go to the treasury.
  forfeited.forEach((e: any) => {
    dailyFees.add(usdt, e.amount, LABELS.disputeBonds);
    dailyRevenue.add(usdt, e.amount, LABELS.disputeBonds);
  });

  // Fee on each fill of the position exchange, sent to the treasury.
  const fills = await getLogs({ target: exchange, eventAbi: EVENTS.orderFilled });
  fills.forEach((e: any) => {
    dailyFees.add(usdt, e.fee, LABELS.exchange);
    dailyRevenue.add(usdt, e.fee, LABELS.exchange);
  });

  // Quick Rounds: fee taken from each winner's profit when they claim (refunds carry no fee).
  if (quickRounds.length) {
    const claims = await getLogs({ targets: quickRounds, eventAbi: EVENTS.quickClaimed });
    claims.forEach((e: any) => {
      if (e.refund) return;
      dailyFees.add(usdt, e.fee, LABELS.quickRounds);
      dailyRevenue.add(usdt, e.fee, LABELS.quickRounds);
    });
  }

  return { dailyFees, dailyRevenue, dailySupplySideRevenue, dailyProtocolRevenue: dailyRevenue };
};

const methodology = {
  Fees: "1% trading fee on every stake, the settlement fee on winners' profit, forfeited dispute bonds, the position exchange fee on each fill, and the Quick Rounds fee on winners' profit.",
  Revenue: "The treasury's share: trading fees after the market creator's share, the treasury's part of settlement fees, forfeited dispute bonds, position exchange fees and Quick Rounds fees.",
  SupplySideRevenue: "The market creator's share of trading fees and the validators' share of settlement fees.",
  ProtocolRevenue: "All revenue goes to the Asset Oracle treasury.",
};

const breakdownMethodology = {
  Fees: {
    [LABELS.trading]: "1% fee on every stake, recognised when the market closes with stakes on both sides.",
    [LABELS.settlement]: "Fee taken from winners' profit when a market settles.",
    [LABELS.disputeBonds]: "Bonds posted on disputes that were rejected.",
    [LABELS.exchange]: "Fee on each fill on the position exchange, where people buy and sell open positions.",
    [LABELS.quickRounds]: "Fee taken from winners' profit in five-minute Quick Rounds.",
  },
  Revenue: {
    [LABELS.tradingToTreasury]: "Trading fees left for the treasury after the market creator's share.",
    [LABELS.settlementToTreasury]: "The treasury's part of settlement fees.",
    [LABELS.disputeBonds]: "Forfeited dispute bonds, all to the treasury.",
    [LABELS.exchange]: "Position exchange fees, all to the treasury.",
    [LABELS.quickRounds]: "Quick Rounds fees, all to the treasury.",
  },
  SupplySideRevenue: {
    [LABELS.tradingToCreators]: "The market creator's share of trading fees.",
    [LABELS.settlementToValidators]: "The validators' share of settlement fees, paid to the wallets that confirm results.",
  },
  ProtocolRevenue: {
    [LABELS.tradingToTreasury]: "Trading fees left for the treasury after the market creator's share.",
    [LABELS.settlementToTreasury]: "The treasury's part of settlement fees.",
    [LABELS.disputeBonds]: "Forfeited dispute bonds, all to the treasury.",
    [LABELS.exchange]: "Position exchange fees, all to the treasury.",
    [LABELS.quickRounds]: "Quick Rounds fees, all to the treasury.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: {
    [CHAIN.ASSETCHAIN]: { start: "2026-12-02" }, // Markets V5 deployed 2 Dec 2026 (Quick Rounds 3 Dec, Markets V6 7 Dec)
    [CHAIN.BSC]: { start: "2026-12-02" }, // no earlier than the first Asset Oracle mainnet deployment
    [CHAIN.BASE]: { start: "2026-12-09" }, // Markets V6 deployed 9 Dec 2026 (block 68244630)
  },
  methodology,
  breakdownMethodology,
};

export default adapter;
