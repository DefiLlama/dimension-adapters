import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { fetchTransfersFromLIFIAPI } from "../helpers/aggregators/lifi";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";

// LI.FI pays Pistachio's share of the fee to 0x6209517A9496987C2AaDd03157D1858927e303Ed inside each order's transaction.
// Its on-chain events no longer carry the integrator name, so the share is read from its analytics API.
const INTEGRATOR = "pistachio";

const chainConfig: Record<string, { chainId: number, start: string }> = {
  [CHAIN.BASE]: { chainId: 8453, start: '2025-12-27' },
  [CHAIN.ETHEREUM]: { chainId: 1, start: '2025-12-27' },
  [CHAIN.ARBITRUM]: { chainId: 42161, start: '2025-12-27' },
  [CHAIN.BSC]: { chainId: 56, start: '2025-12-27' },
  [CHAIN.OPTIMISM]: { chainId: 10, start: '2025-12-27' },
  [CHAIN.SCROLL]: { chainId: 534352, start: '2025-12-27' },
  [CHAIN.MANTLE]: { chainId: 5000, start: '2025-12-27' },
}

// one request for all chains of the window (li.quest allows 100 a minute)
const prefetch = async (options: FetchOptions): Promise<any> => fetchTransfersFromLIFIAPI(options.startTimestamp, options.endTimestamp, [INTEGRATOR]);

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();

  for (const { sending, feeCosts } of options.preFetchedResults) {
    if (sending.chainId !== chainConfig[options.chain].chainId) continue;
    for (const { amount, amountUSD, feeSplit } of feeCosts ?? []) {
      if (!feeSplit || !Number(amount)) continue;
      dailyFees.addUSDValue(Number(amountUSD ?? 0) * Number(feeSplit.integratorFee) / Number(amount), METRIC.SERVICE_FEES);
    }
  }

  return {
    dailyFees,
    dailyRevenue: dailyFees,
    dailyProtocolRevenue: dailyFees,
  };
};

const feeBreakdown = {
  [METRIC.SERVICE_FEES]: "Pistachio's share of the fee on swaps and bridges routed through LI.FI. LI.FI's own share is excluded.",
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  prefetch,
  fetch,
  adapter: chainConfig,
  methodology: {
    Fees: "Pistachio's share of the fee users pay on swaps and bridges routed through LI.FI. LI.FI's own share is excluded.",
    Revenue: "Pistachio keeps its whole share.",
    ProtocolRevenue: "Pistachio keeps its whole share.",
  },
  breakdownMethodology: { Fees: feeBreakdown, Revenue: feeBreakdown, ProtocolRevenue: feeBreakdown },
};

export default adapter;
