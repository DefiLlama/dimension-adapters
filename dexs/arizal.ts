import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";
import { METRIC } from "../helpers/metrics";

const ARIZAL_EXCHANGES = [
  "0xdAafA03dE2D4aC854AbB7Ec7b3D05060F3f6cb3d", // v2.4
  "0x2f8858F82e72E11E340d469adeaEB197f3bF6638", // v2.5
];
const USDC = ADDRESSES.arbitrum.USDC_CIRCLE;
const PRICE_SCALE = 1000n;
const TAKER_SIDE_YES = 0;
const TRADING_FEES_TO_PROTOCOL = "Trading Fees To Protocol";

const ABI = {
  FILL_SETTLED:
    "event FillSettled(bytes32 indexed marketId, bytes32 yesOrderHash, bytes32 noOrderHash, uint256 size, uint16 yesPrice, uint16 noPrice, uint8 takerSide, int256 yesPnl, int256 noPnl, uint256 takerFee, uint256 gasFee)",
  CLOSE_SETTLED:
    "event CloseSettled(bytes32 indexed marketId, address indexed seller, address indexed buyer, uint8 side, uint16 price, uint256 size, uint256 proceeds, uint256 takerFee, bool buyerIsTaker)",
};

async function fetch(options: FetchOptions) {
  const dailyVolume = options.createBalances();
  const dailyNotionalVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();

  const [fillLogs, closeLogs] = await Promise.all([
    options.getLogs({ targets: ARIZAL_EXCHANGES, eventAbi: ABI.FILL_SETTLED }),
    options.getLogs({ targets: ARIZAL_EXCHANGES, eventAbi: ABI.CLOSE_SETTLED }),
  ]);

  const addTakerFee = (takerFee: bigint) => {
    dailyFees.add(USDC, takerFee, METRIC.TRADING_FEES);
    dailyRevenue.add(USDC, takerFee, TRADING_FEES_TO_PROTOCOL);
  };

  for (const log of fillLogs) {
    const makerPrice = Number(log.takerSide) === TAKER_SIDE_YES ? log.noPrice : log.yesPrice;
    const takerPaid = BigInt(log.size) * (PRICE_SCALE - BigInt(makerPrice)) / PRICE_SCALE;
    dailyVolume.add(USDC, takerPaid);
    dailyNotionalVolume.add(USDC, log.size);
    addTakerFee(log.takerFee);
  }

  for (const log of closeLogs) {
    dailyVolume.add(USDC, log.proceeds);
    dailyNotionalVolume.add(USDC, log.size);
    addTakerFee(log.takerFee);
  }

  return {
    dailyVolume,
    dailyNotionalVolume,
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
  };
}

const methodology = {
  Volume:
    "USDC paid by takers for outcome shares: on new YES/NO matches the taker's payment at the resting order's price, and on trades of existing shares the USDC the buyer pays the seller.",
  NotionalVolume: "Face value ($1 per share) of the outcome shares bought by takers and of existing shares traded.",
  Fees: "Trading fees paid in USDC by takers on every matched trade; makers pay no fee.",
  Revenue: "All taker trading fees, kept by the protocol.",
  ProtocolRevenue: "All taker trading fees, sent to the protocol fee account.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.TRADING_FEES]: "Fees paid in USDC by takers on every matched trade.",
  },
  Revenue: {
    [TRADING_FEES_TO_PROTOCOL]: "All taker trading fees, kept by the protocol.",
  },
  ProtocolRevenue: {
    [TRADING_FEES_TO_PROTOCOL]: "All taker trading fees, sent to the protocol fee account.",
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
