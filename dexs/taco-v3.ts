import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";
import { METRIC } from "../helpers/metrics";

// BNBExchange proxy, https://taco.trade/docs/contract-addresses/
const EXCHANGE = "0x65385ef7ad0caf3ac0dccc8f4c1a45868728ae71";
const USDT = ADDRESSES.bsc.USDT;

const POSITION_OPENED_ABI = "event PositionOpened(uint256 indexed positionId, address indexed user, uint32 marketId, bool isLong, bool debt, uint64 entryPrice, uint128 margin, uint32 leverage)";
const POSITION_CLOSED_ABI = "event PositionClosed(uint256 indexed positionId, address indexed user, uint64 exitPrice, int256 rawPnl, int256 adjustedPnl, bool debt, uint256 fee)";
const PROTOCOL_FEE_ABI = "event ProtocolFee(uint256 indexed positionId, uint256 feeDeducted, uint256 feeDistributed, uint256 vaultFee, uint256 platformFee)";
const MARKET_FEES_CLAIMED_ABI = "event MarketFeesClaimed(address indexed recipient, uint256 amount)";
const GET_POSITION_ABI = "function getPosition(uint256 positionId) view returns ((address user, uint32 instrumentId, uint64 entryPrice, uint128 margin, uint32 leverage, uint64 openedAt, bool isLong, bool debt, bool active, uint256 quantity))";

const LABELS = {
  SETTLEMENT_FEES: "Settlement Fees",
  PROFIT_DEDUCTION: "Profit Deduction",
  OPEN_CLOSE_FEES_TO_PROTOCOL: "Open/Close Fees To Protocol",
  SETTLEMENT_FEES_TO_PROTOCOL: "Settlement Fees To Protocol",
  SETTLEMENT_FEES_TO_VAULT: "Settlement Fees To TLP Vault",
  PROFIT_DEDUCTION_TO_VAULT: "Profit Deduction To TLP Vault",
};

const isHedgedPair = (a: any, b: any) =>
  a.user !== b.user && a.openedAt === b.openedAt && a.instrumentId === b.instrumentId &&
  a.margin === b.margin && a.leverage === b.leverage && a.isLong !== b.isLong;

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyUserFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const [openLogs, closeLogs, protocolFeeLogs, marketFeeClaims, accruedMarketFeesStart, accruedMarketFeesEnd] = await Promise.all([
    options.getLogs({ target: EXCHANGE, eventAbi: POSITION_OPENED_ABI }),
    options.getLogs({ target: EXCHANGE, eventAbi: POSITION_CLOSED_ABI }),
    options.getLogs({ target: EXCHANGE, eventAbi: PROTOCOL_FEE_ABI }),
    options.getLogs({ target: EXCHANGE, eventAbi: MARKET_FEES_CLAIMED_ABI }),
    options.fromApi.call({ target: EXCHANGE, abi: "uint256:accruedMarketFees", permitFailure: true }),
    options.toApi.call({ target: EXCHANGE, abi: "uint256:accruedMarketFees", permitFailure: true }),
  ]);

  const tradedIds = [...openLogs, ...closeLogs].map((log) => Number(log.positionId));
  const lookupIds = [...new Set(tradedIds.flatMap((id) => [id - 1, id, id + 1]))];
  const positions = await options.api.multiCall({ abi: GET_POSITION_ABI, target: EXCHANGE, calls: lookupIds });
  const positionById = new Map(lookupIds.map((id, i) => [id, positions[i]]));

  // Wash: wallets funded by one EOA open equal and opposite positions side by side (adjacent ids, same second)
  for (const id of tradedIds) {
    const position = positionById.get(id);
    const isWash = [id - 1, id + 1].some((neighbourId) => isHedgedPair(position, positionById.get(neighbourId)));
    if (!isWash) dailyVolume.add(USDT, BigInt(position.margin) * BigInt(position.leverage));
  }

  const marketFees = BigInt(accruedMarketFeesEnd ?? 0) - BigInt(accruedMarketFeesStart ?? 0)
    + marketFeeClaims.reduce((sum, log) => sum + BigInt(log.amount), 0n);
  dailyFees.add(USDT, marketFees, METRIC.OPEN_CLOSE_FEES);
  dailyUserFees.add(USDT, marketFees, METRIC.OPEN_CLOSE_FEES);
  dailyRevenue.add(USDT, marketFees, LABELS.OPEN_CLOSE_FEES_TO_PROTOCOL);

  const winningIds = new Set<string>();
  for (const log of closeLogs) {
    if (BigInt(log.rawPnl) <= 0n) continue;
    winningIds.add(String(log.positionId));
    const profitDeduction = BigInt(log.rawPnl) - BigInt(log.adjustedPnl);
    dailyFees.add(USDT, profitDeduction, LABELS.PROFIT_DEDUCTION);
    dailyUserFees.add(USDT, profitDeduction, LABELS.PROFIT_DEDUCTION);
    dailySupplySideRevenue.add(USDT, profitDeduction, LABELS.PROFIT_DEDUCTION_TO_VAULT);
  }

  for (const log of protocolFeeLogs) {
    const settlementFee = BigInt(log.vaultFee) + BigInt(log.platformFee);
    dailyFees.add(USDT, settlementFee, LABELS.SETTLEMENT_FEES);
    if (winningIds.has(String(log.positionId))) dailyUserFees.add(USDT, settlementFee, LABELS.SETTLEMENT_FEES);
    dailySupplySideRevenue.add(USDT, log.vaultFee, LABELS.SETTLEMENT_FEES_TO_VAULT);
    dailyRevenue.add(USDT, log.platformFee, LABELS.SETTLEMENT_FEES_TO_PROTOCOL);
  }

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
    dailySupplySideRevenue,
  };
};

const methodology = {
  Volume: "Notional value (margin times leverage) of positions opened and closed on Taco. Excludes liquidations and wash pairs, where two wallets open equal and opposite positions on the same market at the same moment.",
  Fees: "Open and close fees on position notional (since 2026-12-08), the 2% settlement fee on realized profit, realized loss or liquidated margin, and the part of winning traders' profit the TLP Vault keeps.",
  UserFees: "Open and close fees, the 2% settlement fee on winning traders' profit, and the part of their profit the TLP Vault keeps. Settlement fees on losses and liquidations come out of what the Vault receives, so traders do not pay them.",
  Revenue: "Open and close fees, and half of the 2% settlement fees, kept by Taco. Referral rewards Taco pays off-chain from its share are not deducted.",
  ProtocolRevenue: "Open and close fees, and half of the 2% settlement fees, kept by the Taco platform. Referral rewards Taco pays off-chain from its share are not deducted.",
  SupplySideRevenue: "Half of the 2% settlement fees, plus the part of winning traders' profit withheld at settlement, kept by TLP Vault depositors.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.OPEN_CLOSE_FEES]: "Fee on position notional charged when a position is opened and when it is closed (since 2026-12-08).",
    [LABELS.SETTLEMENT_FEES]: "2% fee on realized profit, realized loss or liquidated margin.",
    [LABELS.PROFIT_DEDUCTION]: "Part of a winning trader's profit withheld at settlement (price buffer and asymmetric deduction).",
  },
  UserFees: {
    [METRIC.OPEN_CLOSE_FEES]: "Fee on position notional paid by traders when they open and close positions (since 2026-12-08).",
    [LABELS.SETTLEMENT_FEES]: "2% fee deducted from winning traders' profit.",
    [LABELS.PROFIT_DEDUCTION]: "Part of a winning trader's profit withheld at settlement (price buffer and asymmetric deduction).",
  },
  Revenue: {
    [LABELS.OPEN_CLOSE_FEES_TO_PROTOCOL]: "Open and close fees, sent to Taco's market fee recipient.",
    [LABELS.SETTLEMENT_FEES_TO_PROTOCOL]: "Half of the 2% settlement fees, kept by Taco.",
  },
  ProtocolRevenue: {
    [LABELS.OPEN_CLOSE_FEES_TO_PROTOCOL]: "Open and close fees, sent to Taco's market fee recipient.",
    [LABELS.SETTLEMENT_FEES_TO_PROTOCOL]: "Half of the 2% settlement fees, kept by Taco.",
  },
  SupplySideRevenue: {
    [LABELS.SETTLEMENT_FEES_TO_VAULT]: "Half of the 2% settlement fees, kept in the TLP Vault.",
    [LABELS.PROFIT_DEDUCTION_TO_VAULT]: "Part of winning traders' profit withheld at settlement, kept in the TLP Vault.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.BSC],
  start: "2026-12-04",
  methodology,
  breakdownMethodology,
};

export default adapter;
