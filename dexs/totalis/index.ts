import { FetchOptions, FetchResultV2, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import ADDRESSES from "../../helpers/coreAssets.json";

// Fees never enter maker capital. The entry fee is taken from the taker's stake before the net joins
// vault_gross and stake_escrow. The profit fee is taken from the taker's winnings. withdrawMaker pays
// only free collateral from those lanes, so an outside maker cannot withdraw either fee.
// The earlier vault 0x0cbffe7b40b64d5fd04f1288f4c9fe0fc50e2f83 is in TVL only: it has no Open or Claimed events since 2026-12-01.
//
// TicketOpened and Claimed match the logs on the live vault. Checked against the first accept
// 0x7cb4ed7461ee3507c62553cd7ceeb6bf99bcfe1683d9bfd8f69cc95231ca7ea4 (gross 10000000, entryFee 150000)
// and claim 0x62cebbc1727ada34635c451237b941c787085fb98e13c2049230a3cb00de2759 (profit 2997157, profitFee 29971).
const VAULT = "0xf1461f93a1c20dea830153cb66222e98c87e8402";
const USDC = ADDRESSES.hyperliquid.USDC;

const TICKET_OPENED = "event TicketOpened(bytes32 indexed ticketId, uint64 indexed makerId, address indexed owner, uint128 gross, uint128 entryFee, uint128 net, uint128 payout, uint16 feeBps, (uint32 outcomeId, uint8 side)[] legs)";
const CLAIMED = "event Claimed(bytes32 indexed ticketId, uint64 indexed makerId, address indexed owner, uint128 profit, uint128 profitFee, uint128 residual)";

const fetch = async (options: FetchOptions): Promise<FetchResultV2> => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();

  const [opens, claims] = await Promise.all([
    options.getLogs({ target: VAULT, eventAbi: TICKET_OPENED }),
    options.getLogs({ target: VAULT, eventAbi: CLAIMED }),
  ]);

  for (const log of opens) {
    dailyVolume.add(USDC, log.gross);
    dailyFees.add(USDC, log.entryFee, METRIC.OPEN_CLOSE_FEES);
  }
  for (const log of claims) dailyFees.add(USDC, log.profitFee, METRIC.PERFORMANCE_FEES);

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue: dailyFees.clone(),
    dailyProtocolRevenue: dailyFees.clone(),
  };
};

const methodology = {
  Volume: "Gross USDC stake on Totalis RFQ accepts, including the entry fee. One-leg and multi-leg positions both count. A claim is settlement and is not volume.",
  Fees: "Entry fee taken when an RFQ opens, plus the profit fee taken when winnings are claimed.",
  UserFees: "Entry fees and profit fees paid by the position holder.",
  Revenue: "Entry and profit fees, all retained by Totalis. Fees are held separately from maker capital and makers cannot withdraw them.",
  ProtocolRevenue: "Entry and profit fees, all retained by Totalis. Fees are held separately from maker capital and makers cannot withdraw them.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.OPEN_CLOSE_FEES]: "Fee taken from the stake when an RFQ position opens.",
    [METRIC.PERFORMANCE_FEES]: "Fee taken from profit when a winning position is claimed.",
  },
  UserFees: {
    [METRIC.OPEN_CLOSE_FEES]: "Entry fee paid by the position holder when an RFQ opens.",
    [METRIC.PERFORMANCE_FEES]: "Profit fee paid by the position holder when winnings are claimed.",
  },
  Revenue: {
    [METRIC.OPEN_CLOSE_FEES]: "Entry fee retained by Totalis.",
    [METRIC.PERFORMANCE_FEES]: "Profit fee retained by Totalis.",
  },
  ProtocolRevenue: {
    [METRIC.OPEN_CLOSE_FEES]: "Entry fee retained by Totalis.",
    [METRIC.PERFORMANCE_FEES]: "Profit fee retained by Totalis.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.HYPERLIQUID],
  start: "2026-12-01",
  methodology,
  breakdownMethodology,
};

export default adapter;
