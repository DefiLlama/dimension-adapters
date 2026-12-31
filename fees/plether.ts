import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// Arbitrum One Core v2.3.0 deployment manifest:
// https://github.com/Plether-Fi/plether-app/blob/master/config/perps/arbitrum-one-v2.3.0.json
const CFD_ENGINE = "0x8F21285D61A401aca4DB69e042f991Ac3bAEe602";
const ORDER_LIFECYCLE_BOOK = "0xE3452be7c1703c3f16fD80fCaEB61732F43bDAA6";
const SETTLEMENT_SIDECAR = "0xD2153F5Eeb05ba79DaE41fBAB67A8cA72e795BCA";
const USDG = "0x004B506865409877C9fA29bfb1ebA929984B9bbC";

const LIFECYCLE_STATUS_EXECUTED = 2n;

const ORDER_FINALIZED_EVENT =
  "event OrderFinalized(uint64 indexed orderId, address indexed account, bytes32 indexed clientOrderId, bytes32 receiptHash, uint64 terminalBlock, uint64 terminalTime, (uint64 orderId, address account, bytes32 clientOrderId, bytes32 intentHash, bytes32 expectedConfigHash, bytes32 observedConfigHash, uint8 status, uint8 reason, uint8 executionMode, address executor, uint8 priceSource, uint256 executionPrice, uint256 neutralMarkPrice, uint256 poolDepthAssets, uint64 oraclePublishTime, bool priceReachedEngine, uint256 bountyAssets, address bountyRecipient, uint8 bountyDisposition, (bytes4 selector, uint8 category, uint8 code, uint8 constraint, uint256 actual, uint256 limit, bytes32 revertDataHash) failure, (uint256 executionNotionalAssets, int256 realizedPnlAssets, int256 vpiAssets, int256 carryAssets, uint256 executionFeeAssets, uint256 frozenSpreadAssets, uint256 actionChargeAssessedAssets, uint256 actionChargeCollectedAssets, uint256 grossAccountDebitAssets, uint256 preSettlementBalanceAssets, uint256 postSettlementBalanceAssets, uint256 preTraderClaimBalanceAssets, uint256 postTraderClaimBalanceAssets, uint256 postPositionSize, uint256 postPositionMarginAssets, int256 postPositionEquityAssets, uint256 postLeverageBps, (uint256 postFreeSettlementAssets, uint256 safeMarginReleaseAssets, uint256 actionChargeFromReleasedMarginAssets, uint256 netReleasedMarginAssets, uint256 priceLossAssets, uint256 pricePnlClaimConsumedAssets, uint256 pricePnlPledgeConsumedAssets, uint256 priceLossWrittenOffAssets, uint256 actionChargeWithheldAssets, uint256 actionChargeWaivedAssets) close) economics, (uint256 carryCollectedAssets, uint256 carryOutstandingAssets, uint256 bountyFromFreeAssets, uint256 settlementBeforeAssets, uint256 settlementAfterAssets, uint256 freeSettlementAfterAssets) commitment, (uint256 bountyEntitlementAssets, uint256 bountyPaidAssets, uint256 bountyRefundedAssets, uint256 bountyForfeitedAssets, uint8 discrepancy) bounty, (uint64 submitBy, uint32 executionWindowSeconds, uint64 commitTimestamp, uint64 executionDeadline) timing) receipt)";
const CARRY_REALIZED_EVENT =
  "event CarryRealized(address indexed account, uint256 realizedCarryAssets, uint256 freeSettlementConsumedAssets, uint256 marginConsumedAssets, uint256 remainingUnsettledCarryAssets)";
const FROZEN_CLOSE_SPREAD_EVENT =
  "event FrozenCloseSpreadSettled(address indexed account, uint256 assessedAssets, uint256 paidAssets, uint256 waivedAssets)";
const POSITION_LIQUIDATED_EVENT =
  "event PositionLiquidated(address indexed account, uint8 side, uint256 size, uint256 price, uint256 keeperBounty)";
const BOUNTY_CREDITED_EVENT =
  "event BountyCredited(address indexed sourceAccount, address indexed beneficiary, uint256 amountAssets)";
const RISK_PARAMS_ABI =
  "function riskParams() view returns (uint256 vpiFactor, uint256 maxSkewRatio, uint256 maintMarginBps, uint256 initMarginBps, uint256 fadMarginBps, uint256 baseCarryBps, uint256 minBountyAssets, uint256 bountyBps, uint256 keeperShareBps, uint256 protocolShareBps)";

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const [orderLogs, carryLogs, frozenSpreadLogs, liquidationLogs, bountyLogs] = await Promise.all([
    options.getLogs({ target: ORDER_LIFECYCLE_BOOK, eventAbi: ORDER_FINALIZED_EVENT }),
    options.getLogs({ target: CFD_ENGINE, eventAbi: CARRY_REALIZED_EVENT }),
    options.getLogs({ target: SETTLEMENT_SIDECAR, eventAbi: FROZEN_CLOSE_SPREAD_EVENT }),
    options.getLogs({ target: CFD_ENGINE, eventAbi: POSITION_LIQUIDATED_EVENT }),
    options.getLogs({ target: CFD_ENGINE, eventAbi: BOUNTY_CREDITED_EVENT }),
  ]);

  for (const { receipt } of orderLogs) {
    if (BigInt(receipt.status) !== LIFECYCLE_STATUS_EXECUTED) continue;
    const { executionFeeAssets, vpiAssets, actionChargeAssessedAssets, close } = receipt.economics;
    const vpiRebate = BigInt(vpiAssets) < 0n ? -BigInt(vpiAssets) : 0n;
    // assessed charges net out VPI rebates; the execution fee is collected first, so only a waiver larger than the other charges reaches it
    const collectible = BigInt(actionChargeAssessedAssets) + vpiRebate - BigInt(close.actionChargeWaivedAssets);
    const executionFee = BigInt(executionFeeAssets) < collectible ? BigInt(executionFeeAssets) : collectible;
    if (executionFee <= 0n) continue;
    dailyFees.add(USDG, executionFee, "Execution Fees");
    dailyRevenue.add(USDG, executionFee, "Execution Fees To Treasury");
  }

  for (const { realizedCarryAssets } of carryLogs) {
    dailyFees.add(USDG, realizedCarryAssets, "Position Carry Fees");
    dailySupplySideRevenue.add(USDG, realizedCarryAssets, "Position Carry Fees To LPs");
  }

  for (const { paidAssets } of frozenSpreadLogs) {
    dailyFees.add(USDG, paidAssets, "Frozen Close Spread");
    dailySupplySideRevenue.add(USDG, paidAssets, "Frozen Close Spread To LPs");
  }

  const keeperBounties = liquidationLogs.reduce((sum: bigint, log: any) => sum + BigInt(log.keeperBounty), 0n);
  if (keeperBounties > 0n) {
    const { keeperShareBps, protocolShareBps } = await options.toApi.call({ target: CFD_ENGINE, abi: RISK_PARAMS_ABI });
    const liquidationCharges = (keeperBounties * 10_000n) / BigInt(keeperShareBps);
    const protocolShare = (liquidationCharges * BigInt(protocolShareBps)) / 10_000n;
    dailyFees.add(USDG, liquidationCharges, "Liquidation Fees");
    dailySupplySideRevenue.add(USDG, liquidationCharges - protocolShare, "Liquidation Fees To LPs And Keepers");
    if (protocolShare > 0n) dailyRevenue.add(USDG, protocolShare, "Liquidation Fees To Treasury");
  }

  // a credit back to the trader's own account is a refund of an unused bounty
  const bountyPayouts = bountyLogs.filter((log: any) => log.sourceAccount.toLowerCase() !== log.beneficiary.toLowerCase());
  if (bountyPayouts.length) {
    const treasury = (await options.toApi.call({ target: CFD_ENGINE, abi: "address:protocolTreasury" })).toLowerCase();
    for (const { beneficiary, amountAssets } of bountyPayouts) {
      dailyFees.add(USDG, amountAssets, "Keeper Execution Bounties");
      if (beneficiary.toLowerCase() === treasury) dailyRevenue.add(USDG, amountAssets, "Forfeited Bounties To Treasury");
      else dailySupplySideRevenue.add(USDG, amountAssets, "Keeper Execution Bounties To Keepers");
    }
  }

  return {
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
    dailySupplySideRevenue,
  };
};

const methodology = {
  Fees: "Fees paid by Plether Perps traders: the 0.04% execution fee, 5% APR position carry, the 0.50% spread on closes while the oracle is frozen, liquidation charges, and the execution and TP/SL bounties traders pay to keepers (refunds of unused bounties excluded). Excludes virtual price impact, a skew charge that is refunded when the position closes.",
  UserFees: "Fees paid by Plether Perps traders: the 0.04% execution fee, 5% APR position carry, the 0.50% spread on closes while the oracle is frozen, liquidation charges, and the execution and TP/SL bounties traders pay to keepers (refunds of unused bounties excluded).",
  Revenue: "The 0.04% execution fee, the protocol's share of liquidation charges (0% at launch) and keeper bounties forfeited when an account is liquidated, kept by the Plether treasury.",
  ProtocolRevenue: "The 0.04% execution fee, the protocol's share of liquidation charges (0% at launch) and keeper bounties forfeited when an account is liquidated, sent to the Plether treasury.",
  SupplySideRevenue: "Position carry, frozen-oracle close spreads and the LP share of liquidation charges paid to HousePool LPs, plus the execution and TP/SL bounties and the liquidation-charge share paid to keepers. Refunds of unused bounties are excluded.",
};

const breakdownMethodology = {
  Fees: {
    "Execution Fees": "0.04% execution fee on the notional of executed orders.",
    "Position Carry Fees": "5% APR carry charged on each position's maximum possible profit.",
    "Frozen Close Spread": "0.50% spread paid on reductions and closes while the oracle is frozen.",
    "Liquidation Fees": "Liquidation charge of 0.10% of notional (minimum 1 USDG, capped at the reachable collateral).",
    "Keeper Execution Bounties": "Bounties traders pay to keepers: 0.01% of notional (0.01-0.25 USDG) per opening or increase order and 0.25 USDG per TP/SL trigger. Close orders pay none; refunds of unused bounties are excluded.",
  },
  Revenue: {
    "Execution Fees To Treasury": "Execution fees credited to the Plether treasury.",
    "Liquidation Fees To Treasury": "Treasury share of liquidation charges (0% at launch).",
    "Forfeited Bounties To Treasury": "Unpaid keeper bounties forfeited to the Plether treasury when an account is liquidated.",
  },
  ProtocolRevenue: {
    "Execution Fees To Treasury": "Execution fees credited to the Plether treasury.",
    "Liquidation Fees To Treasury": "Treasury share of liquidation charges (0% at launch).",
    "Forfeited Bounties To Treasury": "Unpaid keeper bounties forfeited to the Plether treasury when an account is liquidated.",
  },
  SupplySideRevenue: {
    "Position Carry Fees To LPs": "Position carry paid to HousePool Senior and Junior LPs.",
    "Frozen Close Spread To LPs": "Frozen-oracle close spreads paid to HousePool LPs.",
    "Liquidation Fees To LPs And Keepers": "Liquidating keeper's share (50% at launch) and the LP remainder of liquidation charges.",
    "Keeper Execution Bounties To Keepers": "Execution and TP/SL bounties paid to the keepers that execute or trigger orders.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ARBITRUM],
  start: "2026-12-09",
  methodology,
  breakdownMethodology,
};

export default adapter;
