import { FetchOptions, ProtocolType, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { fetchMantraFees, MANTRA_START } from "./metrics";

const COSMOS_FEES = "Cosmos Transaction Gas Fees";
const EVM_FEES = "EVM Transaction Gas Fees";
const BURNED_FEES = "Transaction Gas Fees Burned";
const ATTO_MANTRA = 1e18;

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  chains: [CHAIN.MANTRA],
  protocolType: ProtocolType.CHAIN,
  // first full day covered by the transaction index
  start: MANTRA_START,
  isExpensiveAdapter: true,
  async fetch({ startTimestamp, endTimestamp, createBalances }: FetchOptions) {
    const { nativeFees, evmFees } = await fetchMantraFees(startTimestamp, endTimestamp);
    const dailyFees = createBalances();
    dailyFees.addCGToken("mantra", Number(nativeFees) / ATTO_MANTRA, COSMOS_FEES);
    dailyFees.addCGToken("mantra", Number(evmFees) / ATTO_MANTRA, EVM_FEES);
    // the chain burns the whole fee collector balance at the end of every block (burn_fees event)
    const dailyRevenue = createBalances();
    dailyRevenue.addCGToken("mantra", Number(nativeFees + evmFees) / ATTO_MANTRA, BURNED_FEES);

    return {
      dailyFees,
      dailyRevenue,
      dailyHoldersRevenue: dailyRevenue.clone(),
    };
  },
  methodology: {
    Fees: "Transaction gas fees paid in MANTRA across Cosmos SDK and EVM transactions.",
    Revenue: "All transaction gas fees, which the chain burns at the end of every block.",
    HoldersRevenue: "All transaction gas fees are burned, reducing the MANTRA supply for token holders.",
  },
  breakdownMethodology: {
    Fees: {
      [COSMOS_FEES]: "Paid gas recorded in Cosmos transaction fee events, excluding EVM transactions.",
      [EVM_FEES]: "Gas used times effective gas price from EVM receipts, including reverted transactions.",
    },
    Revenue: {
      [BURNED_FEES]: "Cosmos and EVM transaction gas fees burned by the chain.",
    },
    HoldersRevenue: {
      [BURNED_FEES]: "Cosmos and EVM transaction gas fees burned by the chain.",
    },
  },
};

export default adapter;
