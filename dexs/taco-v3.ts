import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";

// Taco BNBExchange proxy on BNB Smart Chain (first mainnet positionId=1 opened 2026-12-04 01:23:02 UTC).
// Source: https://taco.trade/docs/contract-addresses/
const EXCHANGE = "0x65385ef7ad0caf3ac0dccc8f4c1a45868728ae71";
// 18-decimal BSC USDT collateral used by BNBExchange.
const USDT = ADDRESSES.bsc.USDT;

const POSITION_OPENED_ABI =
  "event PositionOpened(uint256 indexed positionId, address indexed user, uint32 marketId, bool isLong, bool debt, uint64 entryPrice, uint128 margin, uint32 leverage)";

const POSITION_CLOSED_ABI =
  "event PositionClosed(uint256 indexed positionId, address indexed user, uint64 exitPrice, int256 rawPnl, int256 adjustedPnl, bool debt, uint256 fee)";

const PROTOCOL_FEE_ABI =
  "event ProtocolFee(uint256 indexed positionId, uint256 feeDeducted, uint256 feeDistributed, uint256 vaultFee, uint256 platformFee)";

// Closed positions retain their original margin and leverage in BNBExchange storage,
// allowing deterministic lookup for cross-window closes opened before the current slice.
const GET_POSITION_ABI =
  "function getPosition(uint256 positionId) view returns ((address user, uint32 instrumentId, uint64 entryPrice, uint128 margin, uint32 leverage, uint64 openedAt, bool isLong, bool debt, bool active, uint256 quantity))";

const LABELS = {
  settlementFeesToVault: "Settlement Fees To TLP Vault",
  settlementFeesToProtocol: "Settlement Fees To Protocol",
};

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const [openLogs, closeLogs, protocolFeeLogs] = await Promise.all([
    options.getLogs({ target: EXCHANGE, eventAbi: POSITION_OPENED_ABI }),
    options.getLogs({ target: EXCHANGE, eventAbi: POSITION_CLOSED_ABI }),
    options.getLogs({ target: EXCHANGE, eventAbi: PROTOCOL_FEE_ABI }),
  ]);

  const notionalByPositionId = new Map<string, bigint>();

  for (const log of openLogs) {
    const notional = BigInt(log.margin) * BigInt(log.leverage);
    notionalByPositionId.set(String(log.positionId), notional);
    if (notional > 0n) {
      dailyVolume.add(USDT, notional);
    }
  }

  // Resolve cross-window closes (opened before this slice) via a batched getPosition multiCall.
  const crossWindowIds = Array.from(
    new Set(
      closeLogs
        .map((log) => String(log.positionId))
        .filter((id) => !notionalByPositionId.has(id))
    )
  );

  if (crossWindowIds.length > 0) {
    const positions = await options.api.multiCall({
      abi: GET_POSITION_ABI,
      target: EXCHANGE,
      calls: crossWindowIds,
    });
    for (let idx = 0; idx < crossWindowIds.length; idx++) {
      const pos = positions[idx];
      if (!pos) {
        throw new Error(`taco-v3: missing position data for positionId ${crossWindowIds[idx]}`);
      }
      const notional = BigInt(pos.margin) * BigInt(pos.leverage);
      notionalByPositionId.set(crossWindowIds[idx], notional);
    }
  }

  for (const log of closeLogs) {
    const id = String(log.positionId);
    const notional = notionalByPositionId.get(id);
    if (notional === undefined) {
      throw new Error(`taco-v3: unresolved closing notional for positionId ${id}`);
    }
    if (notional > 0n) {
      dailyVolume.add(USDT, notional);
    }
  }

  // ProtocolFee splits distributed cash settlement fees 50/50 into vaultFee + platformFee (https://taco.trade/docs/fees/);
  // feeDeducted can also include non-cash debt-margin deductions that accrue to neither side.
  for (const log of protocolFeeLogs) {
    const vaultFee = BigInt(log.vaultFee);
    const platformFee = BigInt(log.platformFee);
    if (vaultFee > 0n) {
      dailyFees.add(USDT, vaultFee, LABELS.settlementFeesToVault);
      dailySupplySideRevenue.add(USDT, vaultFee, LABELS.settlementFeesToVault);
    }
    if (platformFee > 0n) {
      dailyFees.add(USDT, platformFee, LABELS.settlementFeesToProtocol);
      dailyRevenue.add(USDT, platformFee, LABELS.settlementFeesToProtocol);
    }
  }

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
    dailySupplySideRevenue,
  };
};

const methodology = {
  Volume:
    "Single-sided taker notional volume (margin * leverage) from both PositionOpened and PositionClosed events on Taco V3's BNBExchange contract on BNB Smart Chain. Cross-window closes resolve position notional via getPosition(positionId). Liquidations are excluded.",
  Fees:
    "Position close and liquidation settlement fees distributed on Taco V3 (vaultFee + platformFee from ProtocolFee events on BNBExchange).",
  UserFees:
    "Position close and liquidation settlement fees paid by traders on Taco V3.",
  Revenue:
    "Protocol share (platformFee) of position settlement fees from ProtocolFee events on BNBExchange.",
  ProtocolRevenue:
    "Protocol share (platformFee) of position settlement fees accruing to the Taco platform.",
  SupplySideRevenue:
    "Liquidity provider share (vaultFee) of position settlement fees retained by the TLP liquidity vault.",
};

const breakdownMethodology = {
  Fees: {
    [LABELS.settlementFeesToVault]:
      "Share of position close and liquidation settlement fees distributed to the TLP liquidity vault.",
    [LABELS.settlementFeesToProtocol]:
      "Share of position close and liquidation settlement fees distributed to the Taco platform.",
  },
  UserFees: {
    [LABELS.settlementFeesToVault]:
      "Share of position close and liquidation settlement fees distributed to the TLP liquidity vault.",
    [LABELS.settlementFeesToProtocol]:
      "Share of position close and liquidation settlement fees distributed to the Taco platform.",
  },
  SupplySideRevenue: {
    [LABELS.settlementFeesToVault]:
      "Share of position close and liquidation settlement fees retained by TLP liquidity providers.",
  },
  Revenue: {
    [LABELS.settlementFeesToProtocol]:
      "Share of position close and liquidation settlement fees accruing to the Taco protocol.",
  },
  ProtocolRevenue: {
    [LABELS.settlementFeesToProtocol]:
      "Share of position close and liquidation settlement fees accruing to the Taco protocol.",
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
