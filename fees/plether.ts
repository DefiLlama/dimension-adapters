import * as sdk from "@defillama/sdk";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// Arbitrum One Core v2.3.0 deployment manifest:
// https://github.com/Plether-Fi/plether-app/blob/master/config/perps/arbitrum-one-v2.3.0.json
const CFD_ENGINE = "0x8F21285D61A401aca4DB69e042f991Ac3bAEe602";
const ORDER_LIFECYCLE_BOOK = "0xE3452be7c1703c3f16fD80fCaEB61732F43bDAA6";
const SETTLEMENT_SIDECAR = "0xD2153F5Eeb05ba79DaE41fBAB67A8cA72e795BCA";
const MARGIN_CLEARINGHOUSE = "0x009Be4f9b826d0eF4D19975FB6c40b8b5A39AEF8";
const HOUSE_POOL = "0x128f195B92b50db1eEBCbBd249d5C5e946DCd786";
const USDG = "0x004B506865409877C9fA29bfb1ebA929984B9bbC"; // Global Dollar (6 decimals)

const LIFECYCLE_STATUS_EXECUTED = 2n; // OrderV3Types.LifecycleStatus.Executed
const MARGIN_BUCKET_POSITION = 0n; // IMarginClearinghouse.MarginBucket.Position
const MARGIN_BUCKET_LIQUIDATION_RESERVE = 3n; // IMarginClearinghouse.MarginBucket.LiquidationReserve

// Exact deployed event signatures verified against Plether-Fi/plether-core
const ORDER_FINALIZED_EVENT =
  "event OrderFinalized(uint64 indexed orderId, address indexed account, bytes32 indexed clientOrderId, bytes32 receiptHash, uint64 terminalBlock, uint64 terminalTime, (uint64 orderId, address account, bytes32 clientOrderId, bytes32 intentHash, bytes32 expectedConfigHash, bytes32 observedConfigHash, uint8 status, uint8 reason, uint8 executionMode, address executor, uint8 priceSource, uint256 executionPrice, uint256 neutralMarkPrice, uint256 poolDepthAssets, uint64 oraclePublishTime, bool priceReachedEngine, uint256 bountyAssets, address bountyRecipient, uint8 bountyDisposition, (bytes4 selector, uint8 category, uint8 code, uint8 constraint, uint256 actual, uint256 limit, bytes32 revertDataHash) failure, (uint256 executionNotionalAssets, int256 realizedPnlAssets, int256 vpiAssets, int256 carryAssets, uint256 executionFeeAssets, uint256 frozenSpreadAssets, uint256 actionChargeAssessedAssets, uint256 actionChargeCollectedAssets, uint256 grossAccountDebitAssets, uint256 preSettlementBalanceAssets, uint256 postSettlementBalanceAssets, uint256 preTraderClaimBalanceAssets, uint256 postTraderClaimBalanceAssets, uint256 postPositionSize, uint256 postPositionMarginAssets, int256 postPositionEquityAssets, uint256 postLeverageBps, (uint256 postFreeSettlementAssets, uint256 safeMarginReleaseAssets, uint256 actionChargeFromReleasedMarginAssets, uint256 netReleasedMarginAssets, uint256 priceLossAssets, uint256 pricePnlClaimConsumedAssets, uint256 pricePnlPledgeConsumedAssets, uint256 priceLossWrittenOffAssets, uint256 actionChargeWithheldAssets, uint256 actionChargeWaivedAssets) close) economics, (uint256 carryCollectedAssets, uint256 carryOutstandingAssets, uint256 bountyFromFreeAssets, uint256 settlementBeforeAssets, uint256 settlementAfterAssets, uint256 freeSettlementAfterAssets) commitment, (uint256 bountyEntitlementAssets, uint256 bountyPaidAssets, uint256 bountyRefundedAssets, uint256 bountyForfeitedAssets, uint8 discrepancy) bounty, (uint64 submitBy, uint32 executionWindowSeconds, uint64 commitTimestamp, uint64 executionDeadline) timing) receipt)";

const CARRY_REALIZED_EVENT =
  "event CarryRealized(address indexed account, uint256 realizedCarryAssets, uint256 freeSettlementConsumedAssets, uint256 marginConsumedAssets, uint256 remainingUnsettledCarryAssets)";

const FROZEN_CLOSE_SPREAD_EVENT =
  "event FrozenCloseSpreadSettled(address indexed account, uint256 assessedAssets, uint256 paidAssets, uint256 waivedAssets)";

const POSITION_LIQUIDATED_EVENT =
  "event PositionLiquidated(address indexed account, uint8 side, uint256 size, uint256 price, uint256 keeperBounty)";

const MARGIN_UNLOCKED_EVENT =
  "event MarginUnlocked(address indexed account, uint8 indexed bucket, uint256 amountAssets)";

const ASSET_SEIZED_EVENT =
  "event AssetSeized(address indexed account, address indexed asset, uint256 amount, address recipient)";

const BOUNTY_CREDITED_EVENT =
  "event BountyCredited(address indexed sourceAccount, address indexed beneficiary, uint256 amountAssets)";

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const [orderLogs, carryLogs, frozenSpreadLogs, liquidationLogs, bountyLogs] = await Promise.all([
    options.getLogs({ target: ORDER_LIFECYCLE_BOOK, eventAbi: ORDER_FINALIZED_EVENT }),
    options.getLogs({ target: CFD_ENGINE, eventAbi: CARRY_REALIZED_EVENT }),
    options.getLogs({ target: SETTLEMENT_SIDECAR, eventAbi: FROZEN_CLOSE_SPREAD_EVENT }),
    options.getLogs({ target: CFD_ENGINE, eventAbi: POSITION_LIQUIDATED_EVENT, onlyArgs: false }),
    options.getLogs({ target: CFD_ENGINE, eventAbi: BOUNTY_CREDITED_EVENT, onlyArgs: false }),
  ]);

  // 1. Execution fees (0.04% of notional -> treasury) and Virtual Price Impact (signed -> LPs)
  for (const log of orderLogs) {
    const receipt = log.receipt;
    if (BigInt(receipt.status) !== LIFECYCLE_STATUS_EXECUTED) continue;

    const econ = receipt.economics;
    const assessedAction = BigInt(econ.actionChargeAssessedAssets);
    const waivedAction = BigInt(econ.close.actionChargeWaivedAssets);
    const recoveredAction = assessedAction > waivedAction ? assessedAction - waivedAction : 0n;
    const assessedExecFee = BigInt(econ.executionFeeAssets);
    const vpi = BigInt(econ.vpiAssets);

    // On unwaived executions, traders pay 100% of executionFeeAssets (credited to treasury directly
    // or via HousePool _settleProtocolFeeTopUp, which does not emit a separate event). On underwater
    // full closes with waivedAction > 0, collection priority is: execution fee -> carry -> positive VPI -> frozen spread.
    let collectedExecFee = assessedExecFee;
    if (waivedAction > 0n) {
      const availableForExecFee = recoveredAction + (vpi < 0n ? -vpi : 0n);
      collectedExecFee = assessedExecFee < availableForExecFee ? assessedExecFee : availableForExecFee;
    }
    if (collectedExecFee > 0n) {
      dailyFees.add(USDG, collectedExecFee, "Execution Fees");
      dailyRevenue.add(USDG, collectedExecFee, "Execution Fees To Treasury");
    }

    if (vpi > 0n) {
      let collectedVpi = vpi;
      if (waivedAction > 0n) {
        const carryAssessed = BigInt(econ.carryAssets) > 0n ? BigInt(econ.carryAssets) : 0n;
        const priorCharges = collectedExecFee + carryAssessed;
        const remainingAfterPrior = recoveredAction > priorCharges ? recoveredAction - priorCharges : 0n;
        collectedVpi = vpi < remainingAfterPrior ? vpi : remainingAfterPrior;
      }
      if (collectedVpi > 0n) {
        dailyFees.add(USDG, collectedVpi, "Virtual Price Impact");
        dailySupplySideRevenue.add(USDG, collectedVpi, "Virtual Price Impact To LPs");
      }
    } else if (vpi < 0n) {
      // Negative VPI is a skew-reducing rebate paid by HousePool LPs to the trader.
      dailyFees.add(USDG, vpi, "Virtual Price Impact");
      dailySupplySideRevenue.add(USDG, vpi, "Virtual Price Impact To LPs");
    }
  }

  // 2. Realized position carry (flat 5.00% APR on max-profit exposure -> 100% HousePool LPs)
  for (const log of carryLogs) {
    const realizedCarry = BigInt(log.realizedCarryAssets);
    if (realizedCarry > 0n) {
      dailyFees.add(USDG, realizedCarry, "Position Carry Fees");
      dailySupplySideRevenue.add(USDG, realizedCarry, "Position Carry Fees To LPs");
    }
  }

  // 3. Frozen-oracle voluntary close spread (0.50% during oracleFrozen -> 100% HousePool LPs)
  for (const log of frozenSpreadLogs) {
    const paidSpread = BigInt(log.paidAssets);
    if (paidSpread > 0n) {
      dailyFees.add(USDG, paidSpread, "Frozen Close Spread");
      dailySupplySideRevenue.add(USDG, paidSpread, "Frozen Close Spread To LPs");
    }
  }

  // 4. Liquidation charges read directly from MarginClearinghouse settlement events
  // In MarginClearinghouse._applyLiquidationSettlementPlan, each liquidation emits:
  //   (a) MarginUnlocked(account, LiquidationReserve=3, totalCharge) BEFORE MarginUnlocked(account, Position=0, ...)
  //   (b) AssetSeized(account, USDG, protocolFee, treasury) when protocolShareBps > 0 (recipient != HOUSE_POOL)
  //   (c) trailing MarginUnlocked(account, LiquidationReserve=3, unusedReserve) AFTER MarginUnlocked(Position=0)
  // Reading these directly avoids rounding from inverting keeperBounty and handles keeperShareBps = 0 or mid-window changes.
  if (liquidationLogs.length > 0) {
    const [unlockLogs, seizedLogs] = await Promise.all([
      options.getLogs({ target: MARGIN_CLEARINGHOUSE, eventAbi: MARGIN_UNLOCKED_EVENT, onlyArgs: false }),
      options.getLogs({ target: MARGIN_CLEARINGHOUSE, eventAbi: ASSET_SEIZED_EVENT, onlyArgs: false }),
    ]);

    const housePoolLower = HOUSE_POOL.toLowerCase();
    const cfdEngineLower = CFD_ENGINE.toLowerCase();
    const sortedLiqs = [...liquidationLogs].sort(
      (a: any, b: any) =>
        Number(a.blockNumber) - Number(b.blockNumber) || Number(a.logIndex) - Number(b.logIndex)
    );
    const prevLiqIndexByTxAccount = new Map<string, number>();

    for (const liq of sortedLiqs) {
      const txHash = String(liq.transactionHash).toLowerCase();
      const account = String(liq.args.account).toLowerCase();
      const liqLogIndex = Number(liq.logIndex);
      const key = `${txHash}:${account}`;
      const minLogIndex = prevLiqIndexByTxAccount.get(key) ?? -1;
      prevLiqIndexByTxAccount.set(key, liqLogIndex);

      const txUnlocks = unlockLogs
        .filter(
          (l: any) =>
            String(l.transactionHash).toLowerCase() === txHash &&
            String(l.args.account).toLowerCase() === account &&
            Number(l.logIndex) > minLogIndex &&
            Number(l.logIndex) < liqLogIndex
        )
        .sort((a: any, b: any) => Number(a.logIndex) - Number(b.logIndex));

      // _realizeCarryFromSettlement can emit an earlier Position=0 unlock before executeLiquidation;
      // the liquidation settlement's Position=0 unlock is always the LAST one before PositionLiquidated,
      // immediately after the LiquidationReserve=3 charge unlock and before any trailing reserve refund.
      const posUnlocks = txUnlocks.filter((l: any) => BigInt(l.args.bucket) === MARGIN_BUCKET_POSITION);
      const posUnlock = posUnlocks[posUnlocks.length - 1];
      const chargeCutoff = posUnlock ? Number(posUnlock.logIndex) : liqLogIndex;

      let totalCharge = 0n;
      for (const u of txUnlocks) {
        if (BigInt(u.args.bucket) === MARGIN_BUCKET_LIQUIDATION_RESERVE && Number(u.logIndex) < chargeCutoff) {
          totalCharge += BigInt(u.args.amountAssets);
        }
      }
      if (totalCharge === 0n) continue;

      // Only inspect AssetSeized logs within _applyLiquidationSettlementPlan (after posUnlock when present)
      // and exclude both HOUSE_POOL (seized margin/LP fee) and CFD_ENGINE (preceding carry seizure).
      const settlementStartIdx = posUnlock ? Number(posUnlock.logIndex) : minLogIndex;
      let protocolShare = 0n;
      for (const s of seizedLogs) {
        const recipient = String(s.args.recipient).toLowerCase();
        if (
          String(s.transactionHash).toLowerCase() === txHash &&
          String(s.args.account).toLowerCase() === account &&
          Number(s.logIndex) > settlementStartIdx &&
          Number(s.logIndex) < liqLogIndex &&
          recipient !== housePoolLower &&
          recipient !== cfdEngineLower
        ) {
          protocolShare += BigInt(s.args.amount);
        }
      }
      if (protocolShare > totalCharge) protocolShare = totalCharge;
      const supplySideShare = totalCharge - protocolShare;

      dailyFees.add(USDG, totalCharge, "Liquidation Fees");
      if (supplySideShare > 0n) {
        dailySupplySideRevenue.add(USDG, supplySideShare, "Liquidation Fees To LPs And Keepers");
      }
      if (protocolShare > 0n) {
        dailyRevenue.add(USDG, protocolShare, "Liquidation Fees To Treasury");
      }
    }
  }

  // 5. Execution & TP/SL trigger bounties (paid to keepers, or forfeited to treasury on liquidation)
  if (bountyLogs.length > 0) {
    const [fromTreasuryRaw, toTreasuryRaw] = await Promise.all([
      options.fromApi.call({ target: CFD_ENGINE, abi: "address:protocolTreasury" }),
      options.toApi.call({ target: CFD_ENGINE, abi: "address:protocolTreasury" }),
    ]);
    const fromTreasury = String(fromTreasuryRaw).toLowerCase();
    const toTreasury = String(toTreasuryRaw).toLowerCase();
    const treasuryByBlock = new Map<number, string>();

    const getTreasuryAtBlock = async (blockNumber: number): Promise<string> => {
      if (fromTreasury === toTreasury) return toTreasury;
      const cached = treasuryByBlock.get(blockNumber);
      if (cached) return cached;
      const blockApi = new sdk.ChainApi({ chain: options.chain, block: blockNumber });
      const resolved = String(
        await blockApi.call({ target: CFD_ENGINE, abi: "address:protocolTreasury" })
      ).toLowerCase();
      treasuryByBlock.set(blockNumber, resolved);
      return resolved;
    };

    for (const log of bountyLogs) {
      const source = String(log.args.sourceAccount).toLowerCase();
      const beneficiary = String(log.args.beneficiary).toLowerCase();
      const amount = BigInt(log.args.amountAssets);
      // Skip self-refunds back to the trader's own clearinghouse account
      if (amount === 0n || source === beneficiary) continue;

      const activeTreasury = await getTreasuryAtBlock(Number(log.blockNumber));
      dailyFees.add(USDG, amount, "Keeper Execution Bounties");
      if (beneficiary === activeTreasury) {
        dailyRevenue.add(USDG, amount, "Forfeited Bounties To Treasury");
      } else {
        dailySupplySideRevenue.add(USDG, amount, "Keeper Execution Bounties To Keepers");
      }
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
  Fees: "All user-paid trading fees on Plether Perps: protocol execution fees, realized position carry, net Virtual Price Impact (VPI), frozen-oracle close spreads, liquidation charges, and keeper execution/protection bounties.",
  Revenue:
    "Protocol execution fees (0.04% of executed notional), any governance-configured protocol share of liquidation charges, and forfeited execution bounties sent to the protocol treasury.",
  ProtocolRevenue:
    "Protocol execution fees (0.04% of executed notional), any governance-configured protocol share of liquidation charges, and forfeited execution bounties sent to the protocol treasury.",
  SupplySideRevenue:
    "LP and keeper share of fees: realized position carry, net VPI, frozen-oracle close spreads, LP and keeper shares of liquidation charges, and keeper execution/protection bounties.",
};

const breakdownMethodology = {
  Fees: {
    "Execution Fees": "0.04% protocol execution fee collected on executed perpetual orders.",
    "Position Carry Fees": "Continuous 5.00% APR carry realized on open positions' maximum-profit exposure.",
    "Virtual Price Impact":
      "Net quadratic skew impact (positive charges minus skew-reducing rebates) settled between traders and the liquidity pool.",
    "Frozen Close Spread": "0.50% spread paid on voluntary position reductions and closes during frozen-oracle windows.",
    "Liquidation Fees": "Liquidation charges (0.10% of notional, minimum 1 USDG) collected on liquidated positions.",
    "Keeper Execution Bounties":
      "Order execution rewards (0.01% clamped 0.01-0.25 USDG) and TP/SL trigger bounties (0.25 USDG) paid by traders.",
  },
  Revenue: {
    "Execution Fees To Treasury": "0.04% protocol execution fees credited to the Plether protocol treasury.",
    "Liquidation Fees To Treasury": "Protocol treasury share of collected liquidation charges (currently 0%).",
    "Forfeited Bounties To Treasury":
      "Reserved opening execution bounties forfeited to the protocol treasury when an account is liquidated before execution.",
  },
  ProtocolRevenue: {
    "Execution Fees To Treasury": "0.04% protocol execution fees credited to the Plether protocol treasury.",
    "Liquidation Fees To Treasury": "Protocol treasury share of collected liquidation charges (currently 0%).",
    "Forfeited Bounties To Treasury":
      "Reserved opening execution bounties forfeited to the protocol treasury when an account is liquidated before execution.",
  },
  SupplySideRevenue: {
    "Position Carry Fees To LPs": "100% of realized position carry paid to HousePool Senior/Junior LPs.",
    "Virtual Price Impact To LPs": "Net VPI charges (minus skew-reducing rebates) accrued to HousePool LPs.",
    "Frozen Close Spread To LPs": "100% of frozen-oracle voluntary close spreads paid to HousePool LPs.",
    "Liquidation Fees To LPs And Keepers":
      "LP pool share (50%) and liquidator keeper share (50%) of collected liquidation charges.",
    "Keeper Execution Bounties To Keepers":
      "Order execution and TP/SL trigger bounties paid to permissionless keepers.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ARBITRUM],
  start: "2026-12-09", // First executed trades on Arbitrum One (contracts deployed 2026-12-08)
  methodology,
  breakdownMethodology,
  // Net Virtual Price Impact (VPI) can be negative in periods where traders primarily close/rebalance pool skew and receive VPI rebates from LPs.
  allowNegativeValue: true,
};

export default adapter;
