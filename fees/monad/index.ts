import { Adapter, FetchOptions, ProtocolType } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { queryChainTransactions } from "../../helpers/indexer";

const fetch = async (options: FetchOptions) => {
  // Monad charges the gas limit, not the gas used
  const row = await queryChainTransactions(options, 'toString(sum(toDecimal256(gas, 0) * toDecimal256(effective_gas_price, 0))) AS fees_wei');
  const baseFees = BigInt(row.base_fees_wei)
  const priorityFees = BigInt(row.fees_wei) - baseFees

  const dailyFees = options.createBalances()
  const dailyRevenue = options.createBalances()

  dailyFees.addGasToken(baseFees, METRIC.TRANSACTION_BASE_FEES)
  dailyFees.addGasToken(priorityFees, METRIC.TRANSACTION_PRIORITY_FEES)

  dailyRevenue.addGasToken(baseFees, METRIC.TRANSACTION_BASE_FEES)

  return {
    dailyFees,
    dailyRevenue,
    dailyHoldersRevenue: dailyRevenue,
  };
};

const adapter: Adapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.MONAD],
  start: '2025-11-24',
  protocolType: ProtocolType.CHAIN,
  methodology: {
    Fees: 'Total MON gas fees (including base fees and priority fees) paid by users',
    Revenue: 'Amount of MON base fees that were burned',
    HoldersRevenue: 'Amount of MON base fees that were burned',
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.TRANSACTION_BASE_FEES]: 'Total MON base fees paid by users',
      [METRIC.TRANSACTION_PRIORITY_FEES]: 'Total MON priority fees paid by users',
    },
    Revenue: {
      [METRIC.TRANSACTION_BASE_FEES]: 'Total MON base fees will be burned',
    },
    HoldersRevenue: {
      [METRIC.TRANSACTION_BASE_FEES]: 'Total MON base fees will be burned',
    },
  }
}

export default adapter;
