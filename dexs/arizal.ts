import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";

const ARIZAL_EXCHANGE = "0xdAafA03dE2D4aC854AbB7Ec7b3D05060F3f6cb3d";
const USDC = ADDRESSES.arbitrum.USDC_CIRCLE;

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

  const [fillLogs, closeLogs] = await Promise.all([
    options.getLogs({
      target: ARIZAL_EXCHANGE,
      eventAbi: ABI.FILL_SETTLED,
    }),
    options.getLogs({
      target: ARIZAL_EXCHANGE,
      eventAbi: ABI.CLOSE_SETTLED,
    }),
  ]);

  for (const log of fillLogs) {
    // Minting fill: YES buyer pays yesPrice*size/1000 and NO buyer pays noPrice*size/1000 (sum = size in USDC 1e6).
    dailyVolume.add(USDC, log.size);
    dailyNotionalVolume.add(USDC, log.size);
    dailyFees.add(USDC, log.takerFee);
  }

  for (const log of closeLogs) {
    // Inventory transfer: buyer pays `proceeds` USDC to seller for `size` outcome shares.
    dailyVolume.add(USDC, log.proceeds);
    dailyNotionalVolume.add(USDC, log.size);
    dailyFees.add(USDC, log.takerFee);
  }

  return {
    dailyVolume,
    dailyNotionalVolume,
    dailyFees,
    dailyRevenue: dailyFees,
    dailyProtocolRevenue: dailyFees,
    dailySupplySideRevenue: 0,
    dailyHoldersRevenue: 0,
  };
}

const methodology = {
  Volume:
    "Total USDC value traded on Arizal Exchange: `size` USDC on minting fills (FillSettled, where YES + NO legs sum to $1 per share) plus `proceeds` USDC on inventory closes (CloseSettled).",
  NotionalVolume:
    "Face value ($1 per outcome share) of all shares traded across FillSettled and CloseSettled events.",
  Fees: "Taker trading fees paid in USDC on FillSettled and CloseSettled events. Makers pay 0%.",
  Revenue: "100% of taker trading fees accrue to the protocol fee account.",
  ProtocolRevenue: "100% of taker trading fees accrue to the protocol fee account.",
  SupplySideRevenue: "Makers pay 0% fees and no portion of taker fees is distributed to LPs on-chain.",
  HoldersRevenue: "Zero on-chain fee distribution to token holders today.",
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ARBITRUM],
  start: "2026-11-27",
  methodology,
};

export default adapter;
