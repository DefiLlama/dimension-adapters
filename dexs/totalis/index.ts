import { FetchOptions, FetchResultV2, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import ADDRESSES from "../../helpers/coreAssets.json";

// vault_address from https://hip4-api.totalis.trade/v1/deployment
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
  start: "2026-10-28",
  methodology,
  breakdownMethodology,
};

export default adapter;
