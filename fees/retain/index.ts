import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { getPositionedLogArgs } from "../../helpers/logs";

const ESCROW = "0x1c3ad48dedf52fd1ea547535ebaada89eebec81d";
const DEPLOY_BLOCK = 19161727;

const EVENTS = {
  Sealed: "event Sealed(uint256 indexed loanId, address indexed cell, address indexed borrower, uint256 offerId, address lender, address collateral, uint256 count, uint256 principal, uint256 repayAmount, uint64 maturity)",
  RollReserved: "event RollReserved(uint256 indexed loanId, uint256 indexed refiLineId, uint256 reservedHype, uint256 commitmentFee, uint256 retainDeposit)",
  RollExecuted: "event RollExecuted(uint256 indexed loanId, uint256 indexed refiLineId, address indexed newLender, uint256 refiUsed, uint256 topUpUsed, uint256 newRepayAmount, uint64 newMaturity, uint256 retainRefund)",
  Refinanced: "event Refinanced(uint256 indexed loanId, uint256 indexed newOfferId, address indexed newLender, uint256 newPrincipal, uint256 newRepayAmount, uint256 topUp, uint64 newMaturity)",
  Repaid: "event Repaid(uint256 indexed loanId, address indexed lender, uint256 repayAmount)",
};

const LABEL = {
  loanInterest: "Fixed-Term Loan Interest",
  commitmentFee: "Reserve-Line Commitment Fees",
};

interface LoanEvent {
  blockNumber: number;
  logIndex: number;
  loanId: string;
  payoff?: bigint;
  newPrincipal?: bigint;
}

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const fromBlock = await options.getFromBlock();
  const toBlock = await options.getToBlock();

  const reserved = await options.getLogs({ target: ESCROW, eventAbi: EVENTS.RollReserved });
  for (const log of reserved) dailyFees.addGasToken(log.commitmentFee, LABEL.commitmentFee);

  const replay = { target: ESCROW, fromBlock: DEPLOY_BLOCK, toBlock, cacheInCloud: true };
  const [sealed, rolls, refis, repaids] = await Promise.all([
    getPositionedLogArgs(options, { ...replay, eventAbi: EVENTS.Sealed }),
    getPositionedLogArgs(options, { ...replay, eventAbi: EVENTS.RollExecuted }),
    getPositionedLogArgs(options, { ...replay, eventAbi: EVENTS.Refinanced }),
    getPositionedLogArgs(options, { target: ESCROW, eventAbi: EVENTS.Repaid }),
  ]);

  const position = ({ blockNumber, logIndex, loanId }: any) => ({ blockNumber, logIndex, loanId: loanId.toString() });
  const events: LoanEvent[] = [
    ...sealed.map((log) => ({ ...position(log), newPrincipal: BigInt(log.principal) })),
    ...rolls.map((log) => ({ ...position(log), payoff: BigInt(log.refiUsed) + BigInt(log.topUpUsed), newPrincipal: BigInt(log.refiUsed) })),
    ...refis.map((log) => ({ ...position(log), payoff: BigInt(log.newPrincipal) + BigInt(log.topUp), newPrincipal: BigInt(log.newPrincipal) })),
    ...repaids.map((log) => ({ ...position(log), payoff: BigInt(log.repayAmount) })),
  ];
  events.sort((a, b) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex);

  const activePrincipal = new Map<string, bigint>();
  for (const event of events) {
    if (event.payoff !== undefined) {
      const principal = activePrincipal.get(event.loanId);
      if (principal === undefined) throw new Error(`Retain: no active principal for loan ${event.loanId}`);
      if (event.blockNumber >= fromBlock) dailyFees.addGasToken(event.payoff - principal, LABEL.loanInterest);
    }
    if (event.newPrincipal !== undefined) activePrincipal.set(event.loanId, event.newPrincipal);
  }

  return {
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailySupplySideRevenue: dailyFees.clone(),
    dailyRevenue: 0,
    dailyProtocolRevenue: 0,
  };
};

const methodology = {
  Fees: "Fixed-term loan interest realized on repayment, rollover, or refinancing, plus upfront RESERVE-B commitment fees, all paid in native HYPE.",
  UserFees: "Borrowers pay fixed-term loan interest on repayment or rollover/refinancing and upfront commitment fees when reserving a RESERVE-B refinance line.",
  SupplySideRevenue: "100% of realized loan interest and RESERVE-B commitment fees go directly to lenders.",
  Revenue: "RetainEscrow takes 0% protocol fee.",
  ProtocolRevenue: "RetainEscrow takes 0% protocol fee.",
};

const breakdownMethodology = {
  Fees: {
    [LABEL.loanInterest]: "Realized fixed-term HYPE loan interest paid on Repaid, RollExecuted, and Refinanced events.",
    [LABEL.commitmentFee]: "Upfront HYPE commitment fees paid when reserving a RESERVE-B refinance line on RollReserved events.",
  },
  UserFees: {
    [LABEL.loanInterest]: "Fixed-term HYPE interest paid by borrowers on repayment, rollover, or refinancing.",
    [LABEL.commitmentFee]: "Upfront HYPE commitment fees paid by borrowers to lock a RESERVE-B refinance line.",
  },
  SupplySideRevenue: {
    [LABEL.loanInterest]: "100% of realized fixed-term loan interest paid directly to lenders.",
    [LABEL.commitmentFee]: "100% of upfront RESERVE-B commitment fees paid directly to reserve-line lenders.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ELYSIUM],
  start: "2026-12-07",
  methodology,
  breakdownMethodology,
};

export default adapter;
