import { FetchOptions, ProtocolType, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { fetchMantraFees, MANTRA_START } from "./metrics";

const COSMOS_FEES = "Cosmos Transaction Gas Fees";
const EVM_FEES = "EVM Transaction Gas Fees";
const ATTO_MANTRA = 1e18;

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  chains: [CHAIN.MANTRA],
  protocolType: ProtocolType.CHAIN,
  // first verified day with transaction index coverage
  start: MANTRA_START,
  isExpensiveAdapter: true,
  skipBreakdownValidation: true, // gross fees only until distribution is verified
  async fetch({ startTimestamp, endTimestamp, createBalances }: FetchOptions) {
    const { nativeFees, evmFees, transactionCount } = await fetchMantraFees(startTimestamp, endTimestamp);
    const dailyFees = createBalances();
    dailyFees.addCGToken("mantra", Number(nativeFees) / ATTO_MANTRA, COSMOS_FEES);
    dailyFees.addCGToken("mantra", Number(evmFees) / ATTO_MANTRA, EVM_FEES);
    return { dailyFees, dailyTransactionsCount: transactionCount };
  },
  methodology: {
    Fees: "Transaction gas fees paid in MANTRA across Cosmos SDK and EVM transactions.",
  },
  breakdownMethodology: {
    Fees: {
      [COSMOS_FEES]: "Paid gas recorded in Cosmos transaction fee events, excluding EVM transactions.",
      [EVM_FEES]: "Gas used times effective gas price from EVM receipts, including reverted transactions.",
    },
  },
};

export default adapter;
