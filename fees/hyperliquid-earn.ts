import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";
import { httpPost } from "../utils/fetchURL";

// Rates and the 10% buffer: https://hyperliquid.gitbook.io/hyperliquid-docs/trading/portfolio-margin
// Manual borrows: https://hyperliquid.gitbook.io/hyperliquid-docs/support/faq/manual-borrows
// Reserve states: https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint#query-all-borrow-lend-reserve-states
type Reserve = { borrowYearlyRate: string; supplyYearlyRate: string; oraclePx: string; totalSupplied: string; totalBorrowed: string };

const LABELS = {
  toSuppliers: 'Borrow Interest To Suppliers',
  toLiquidationBuffer: 'Borrow Interest To Liquidation Buffer',
};

const YEAR = 365 * 24 * 60 * 60;

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  // current state of the HyperCore lending reserves; the info API has no history for them
  const reserves: [number, Reserve][] = await httpPost("https://api.hyperliquid.xyz/info", { type: "allBorrowLendReserveStates" });
  if (!Array.isArray(reserves) || !reserves.length) throw new Error("hyperliquid-earn: no lending reserves returned");

  // the rates are yearly, so scale them to the length of the window
  const period = (options.toTimestamp - options.fromTimestamp) / YEAR;

  for (const [, reserve] of reserves) {
    const price = Number(reserve.oraclePx);
    const borrowInterest = Number(reserve.totalBorrowed) * price * Number(reserve.borrowYearlyRate) * period;
    const supplyInterest = Number(reserve.totalSupplied) * price * Number(reserve.supplyYearlyRate) * period;
    dailyFees.addUSDValue(borrowInterest, METRIC.BORROW_INTEREST);
    dailySupplySideRevenue.addUSDValue(supplyInterest, LABELS.toSuppliers);
    // Docs: "The protocol retains 10% of borrowed interest as a buffer for future liquidations."
    // It is a loss buffer for the reserves (an insurance fund), so it is supply side and not revenue.
    dailySupplySideRevenue.addUSDValue(borrowInterest - supplyInterest, LABELS.toLiquidationBuffer);
  }

  return { dailyFees, dailyRevenue: 0, dailyProtocolRevenue: 0, dailySupplySideRevenue };
};

const adapter: SimpleAdapter = {
  note: "Changes to this adapter's revenue methodology require further approval before merging: a Trueo market depends on this data.",
  version: 2,
  // the info API returns only the current reserve states, so an hourly slice cannot be read
  pullHourly: false,
  fetch,
  chains: [CHAIN.HYPERLIQUID],
  runAtCurrTime: true,
  methodology: {
    Fees: 'Interest paid by borrowers on HyperCore lending (manual borrows and portfolio margin), as a daily run-rate from the current reserve states: borrowed amount x yearly borrow rate, scaled to one day.',
    Revenue: 'None. The 10% of borrow interest that Hyperliquid holds back is a buffer for future liquidations and is counted as supply side.',
    ProtocolRevenue: 'None. The 10% of borrow interest that Hyperliquid holds back is a buffer for future liquidations and is counted as supply side.',
    SupplySideRevenue: 'Interest earned by suppliers, plus the 10% of borrow interest that Hyperliquid holds back as a buffer for future liquidations. Supplied HYPE and BTC are collateral and earn no interest.',
  },
  breakdownMethodology: {
    Fees: { [METRIC.BORROW_INTEREST]: 'Borrowed amount x oracle price x yearly borrow rate, scaled to one day and summed over the reserves.' },
    SupplySideRevenue: {
      [LABELS.toSuppliers]: 'Supplied amount x oracle price x yearly supply rate, scaled to one day and summed over the reserves.',
      [LABELS.toLiquidationBuffer]: 'Borrow interest less the interest earned by suppliers: the 10% that Hyperliquid holds back as a buffer for future liquidations.',
    },
  },
};

export default adapter;
