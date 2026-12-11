import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { getPositionedLogArgs } from "../../helpers/logs";

const ESCROW = "0x1c3ad48dedf52fd1ea547535ebaada89eebec81d";
const DEPLOY_BLOCK = 19161727;

const SEALED_EVENT =
  "event Sealed(uint256 indexed loanId, address indexed cell, address indexed borrower, uint256 offerId, address lender, address collateral, uint256 count, uint256 principal, uint256 repayAmount, uint64 maturity)";
const ROLL_RESERVED_EVENT =
  "event RollReserved(uint256 indexed loanId, uint256 indexed refiLineId, uint256 reservedHype, uint256 commitmentFee, uint256 retainDeposit)";
const ROLL_EXECUTED_EVENT =
  "event RollExecuted(uint256 indexed loanId, uint256 indexed refiLineId, address indexed newLender, uint256 refiUsed, uint256 topUpUsed, uint256 newRepayAmount, uint64 newMaturity, uint256 retainRefund)";
const REFINANCED_EVENT =
  "event Refinanced(uint256 indexed loanId, uint256 indexed newOfferId, address indexed newLender, uint256 newPrincipal, uint256 newRepayAmount, uint256 topUp, uint64 newMaturity)";
const REPAID_EVENT =
  "event Repaid(uint256 indexed loanId, address indexed lender, uint256 repayAmount)";

interface TermEvent {
  blockNumber: number;
  logIndex: number;
  kind: "sealed" | "roll" | "refi" | "repaid";
  loanId: bigint;
  principal: bigint;
  repayAmount: bigint;
}

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const dailyRevenue = options.createBalances();

  const fromBlock = await options.getFromBlock();
  const toBlock = await options.getToBlock();

  // 1. Upfront RESERVE-B commitment fees paid in native HYPE within [fromBlock, toBlock]
  const reserveLogs = await options.getLogs({
    target: ESCROW,
    eventAbi: ROLL_RESERVED_EVENT,
    fromBlock,
    toBlock,
  });
  for (const log of reserveLogs) {
    const fee = BigInt(log.commitmentFee);
    if (fee > 0n) {
      dailyFees.addGasToken(fee);
      dailySupplySideRevenue.addGasToken(fee);
    }
  }

  // 2. Realized fixed-term interest on Repaid, RollExecuted, and Refinanced within [fromBlock, toBlock].
  // Reconstruct each loan's active principal from DEPLOY_BLOCK through toBlock so multi-term loans
  // report exact wei-level interest paid to lenders without double counting.
  const [sealedLogs, rollLogs, refiLogs, repaidLogs] = await Promise.all([
    getPositionedLogArgs(options, { target: ESCROW, eventAbi: SEALED_EVENT, fromBlock: DEPLOY_BLOCK, toBlock, cacheInCloud: true }),
    getPositionedLogArgs(options, { target: ESCROW, eventAbi: ROLL_EXECUTED_EVENT, fromBlock: DEPLOY_BLOCK, toBlock, cacheInCloud: true }),
    getPositionedLogArgs(options, { target: ESCROW, eventAbi: REFINANCED_EVENT, fromBlock: DEPLOY_BLOCK, toBlock, cacheInCloud: true }),
    getPositionedLogArgs(options, { target: ESCROW, eventAbi: REPAID_EVENT, fromBlock, toBlock }),
  ]);

  const timeline: TermEvent[] = [];
  for (const log of sealedLogs) {
    timeline.push({
      blockNumber: log.blockNumber,
      logIndex: log.logIndex,
      kind: "sealed",
      loanId: BigInt(log.loanId),
      principal: BigInt(log.principal),
      repayAmount: BigInt(log.repayAmount),
    });
  }
  for (const log of rollLogs) {
    timeline.push({
      blockNumber: log.blockNumber,
      logIndex: log.logIndex,
      kind: "roll",
      loanId: BigInt(log.loanId),
      principal: BigInt(log.refiUsed),
      repayAmount: BigInt(log.refiUsed) + BigInt(log.topUpUsed),
    });
  }
  for (const log of refiLogs) {
    timeline.push({
      blockNumber: log.blockNumber,
      logIndex: log.logIndex,
      kind: "refi",
      loanId: BigInt(log.loanId),
      principal: BigInt(log.newPrincipal),
      repayAmount: BigInt(log.newPrincipal) + BigInt(log.topUp),
    });
  }
  for (const log of repaidLogs) {
    timeline.push({
      blockNumber: log.blockNumber,
      logIndex: log.logIndex,
      kind: "repaid",
      loanId: BigInt(log.loanId),
      principal: 0n,
      repayAmount: BigInt(log.repayAmount),
    });
  }

  timeline.sort((a, b) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex);

  const activePrincipal = new Map<bigint, bigint>();
  for (const ev of timeline) {
    const inWindow = ev.blockNumber >= fromBlock && ev.blockNumber <= toBlock;
    if (ev.kind === "sealed") {
      activePrincipal.set(ev.loanId, ev.principal);
    } else if (ev.kind === "roll" || ev.kind === "refi") {
      const prevPrincipal = activePrincipal.get(ev.loanId) ?? 0n;
      if (inWindow && ev.repayAmount > prevPrincipal) {
        const interest = ev.repayAmount - prevPrincipal;
        dailyFees.addGasToken(interest);
        dailySupplySideRevenue.addGasToken(interest);
      }
      activePrincipal.set(ev.loanId, ev.principal);
    } else if (ev.kind === "repaid") {
      const prevPrincipal = activePrincipal.get(ev.loanId) ?? 0n;
      if (inWindow && ev.repayAmount > prevPrincipal) {
        const interest = ev.repayAmount - prevPrincipal;
        dailyFees.addGasToken(interest);
        dailySupplySideRevenue.addGasToken(interest);
      }
      activePrincipal.delete(ev.loanId);
    }
  }

  return {
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailySupplySideRevenue,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
  };
};

const methodology = {
  Fees: "Fixed-term loan interest realized on repayment, rollover, or refinancing, plus upfront RESERVE-B commitment fees, all paid in native HYPE.",
  UserFees: "Borrowers pay fixed-term loan interest on repayment or rollover/refinancing and upfront commitment fees when reserving a RESERVE-B refinance line.",
  SupplySideRevenue: "100% of realized loan interest and RESERVE-B commitment fees go directly to lenders.",
  Revenue: "RetainEscrow takes 0% protocol fee.",
  ProtocolRevenue: "RetainEscrow takes 0% protocol fee.",
};

const adapter: SimpleAdapter = {
  version: 2,
  adapter: {
    [CHAIN.ELYSIUM]: {
      fetch,
      start: "2026-12-07",
    },
  },
  methodology,
};

export default adapter;
