import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";
import { METRIC } from "../helpers/metrics";

const ARIZAL_EXCHANGES_LEGACY = [
  "0xdAafA03dE2D4aC854AbB7Ec7b3D05060F3f6cb3d", // v2.4
  "0x2f8858F82e72E11E340d469adeaEB197f3bF6638", // v2.5
];
const ARIZAL_EXCHANGES_V2_6_PLUS = [
  "0x07f75be10dFba1a67f945Bb9D35F9d01f231ADBE", // v2.6
  "0x549Fc35fe005970959d295efac9BbB1392816D3C", // v2.8
];
const USDC = ADDRESSES.arbitrum.USDC_CIRCLE;
const PRICE_SCALE = 1000n;
const TAKER_SIDE_YES = 0;
const TRADING_FEES_TO_PROTOCOL = "Trading Fees To Protocol";
const MAKER_REBATES = "Maker Rebates";

const ABI = {
  FILL_SETTLED_LEGACY:
    "event FillSettled(bytes32 indexed marketId, bytes32 yesOrderHash, bytes32 noOrderHash, uint256 size, uint16 yesPrice, uint16 noPrice, uint8 takerSide, int256 yesPnl, int256 noPnl, uint256 takerFee, uint256 gasFee)",
  CLOSE_SETTLED_LEGACY:
    "event CloseSettled(bytes32 indexed marketId, address indexed seller, address indexed buyer, uint8 side, uint16 price, uint256 size, uint256 proceeds, uint256 takerFee, bool buyerIsTaker)",
  FILL_SETTLED_V2_6:
    "event FillSettled(bytes32 indexed marketId, bytes32 yesOrderHash, bytes32 noOrderHash, uint256 size, uint16 yesPrice, uint16 noPrice, uint8 takerSide, int256 yesPnl, int256 noPnl, uint256 takerFee, uint256 gasFee, uint256 makerRebate, uint256 yesBalance, uint256 noBalance)",
  CLOSE_SETTLED_V2_6:
    "event CloseSettled(bytes32 indexed marketId, address indexed seller, address indexed buyer, uint8 side, uint16 price, uint256 size, uint256 proceeds, uint256 takerFee, bool buyerIsTaker, uint256 makerRebate, uint256 sellerBalance, uint256 buyerBalance)",
};

async function fetch(options: FetchOptions) {
  const dailyVolume = options.createBalances();
  const dailyNotionalVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const [fillLogsLegacy, closeLogsLegacy, fillLogsV26, closeLogsV26] = await Promise.all([
    options.getLogs({ targets: ARIZAL_EXCHANGES_LEGACY, eventAbi: ABI.FILL_SETTLED_LEGACY }),
    options.getLogs({ targets: ARIZAL_EXCHANGES_LEGACY, eventAbi: ABI.CLOSE_SETTLED_LEGACY }),
    options.getLogs({ targets: ARIZAL_EXCHANGES_V2_6_PLUS, eventAbi: ABI.FILL_SETTLED_V2_6 }),
    options.getLogs({ targets: ARIZAL_EXCHANGES_V2_6_PLUS, eventAbi: ABI.CLOSE_SETTLED_V2_6 }),
  ]);

  const addTakerFee = (takerFee: bigint, makerRebate: bigint = 0n) => {
    dailyFees.add(USDC, takerFee, METRIC.TRADING_FEES);
    dailyRevenue.add(USDC, BigInt(takerFee) - BigInt(makerRebate), TRADING_FEES_TO_PROTOCOL);
    dailySupplySideRevenue.add(USDC, makerRebate, MAKER_REBATES);
  };

  for (const log of [...fillLogsLegacy, ...fillLogsV26]) {
    const makerPrice = Number(log.takerSide) === TAKER_SIDE_YES ? log.noPrice : log.yesPrice;
    const takerPaid = BigInt(log.size) * (PRICE_SCALE - BigInt(makerPrice)) / PRICE_SCALE;
    dailyVolume.add(USDC, takerPaid);
    dailyNotionalVolume.add(USDC, log.size);
    addTakerFee(log.takerFee, log.makerRebate);
  }

  for (const log of [...closeLogsLegacy, ...closeLogsV26]) {
    dailyVolume.add(USDC, log.proceeds);
    dailyNotionalVolume.add(USDC, log.size);
    addTakerFee(log.takerFee, log.makerRebate);
  }

  return {
    dailyVolume,
    dailyNotionalVolume,
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  };
}

const methodology = {
  Volume:
    "USDC paid by takers for outcome shares: on new YES/NO matches the taker's payment at the resting order's price, and on trades of existing shares the USDC the buyer pays the seller.",
  NotionalVolume: "Face value ($1 per share) of the outcome shares bought by takers and of existing shares traded.",
  Fees: "Trading fees paid in USDC by takers on every matched trade; makers pay no fee and may earn rebates from v2.6 on.",
  Revenue: "Taker trading fees net of maker rebates, kept by the protocol.",
  ProtocolRevenue: "Taker trading fees net of maker rebates, sent to the protocol fee account.",
  SupplySideRevenue: "Part of the taker trading fee paid back to makers as rebates, from v2.6 on.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.TRADING_FEES]: "Fees paid in USDC by takers on every matched trade.",
  },
  Revenue: {
    [TRADING_FEES_TO_PROTOCOL]: "Taker trading fees net of maker rebates, kept by the protocol.",
  },
  ProtocolRevenue: {
    [TRADING_FEES_TO_PROTOCOL]: "Taker trading fees net of maker rebates, sent to the protocol fee account.",
  },
  SupplySideRevenue: {
    [MAKER_REBATES]: "Part of the taker trading fee paid back to makers as rebates.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ARBITRUM],
  start: "2026-11-27",
  methodology,
  breakdownMethodology,
};

export default adapter;
