import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";
import { httpPost } from "../utils/fetchURL";

// https://hyperliquid.gitbook.io/hyperliquid-docs/trading/portfolio-margin
type Reserve = { borrowYearlyRate: string; supplyYearlyRate: string; oraclePx: string; totalSupplied: string; totalBorrowed: string };

const LABELS = {
  toSuppliers: 'Borrow Interest To Suppliers',
  toProtocol: 'Borrow Interest To Protocol',
};

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  // current state of the HyperCore lending reserves; the info API has no history for them
  const reserves: [number, Reserve][] = await httpPost("https://api.hyperliquid.xyz/info", { type: "allBorrowLendReserveStates" });
  if (!Array.isArray(reserves) || !reserves.length) throw new Error("hyperliquid-earn: no lending reserves returned");

  for (const [, reserve] of reserves) {
    const price = Number(reserve.oraclePx);
    const borrowInterest = Number(reserve.totalBorrowed) * price * Number(reserve.borrowYearlyRate) / 365;
    const supplyInterest = Number(reserve.totalSupplied) * price * Number(reserve.supplyYearlyRate) / 365;
    dailyFees.addUSDValue(borrowInterest, METRIC.BORROW_INTEREST);
    dailySupplySideRevenue.addUSDValue(supplyInterest, LABELS.toSuppliers);
    // the part of the borrow interest that is not paid to suppliers
    dailyRevenue.addUSDValue(borrowInterest - supplyInterest, LABELS.toProtocol);
  }

  return { dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue.clone(), dailySupplySideRevenue };
};

const adapter: SimpleAdapter = {
  version: 2,
  // the info API returns only the current reserve states, so an hourly slice cannot be read
  pullHourly: false,
  fetch,
  chains: [CHAIN.HYPERLIQUID],
  runAtCurrTime: true,
  methodology: {
    Fees: 'Interest paid by borrowers on HyperCore lending (manual borrows and portfolio margin), as a daily run-rate from the current reserve states: borrowed amount x borrow rate / 365.',
    Revenue: 'Borrow interest that is not paid to suppliers. The docs say the protocol retains 10% of borrowed interest as a buffer for future liquidations.',
    ProtocolRevenue: 'Borrow interest that is not paid to suppliers. The docs say the protocol retains 10% of borrowed interest as a buffer for future liquidations.',
    SupplySideRevenue: 'Interest earned by suppliers: supplied amount x supply rate / 365. Supplied HYPE and BTC are collateral and earn no interest.',
  },
  breakdownMethodology: {
    Fees: { [METRIC.BORROW_INTEREST]: 'Borrowed amount x oracle price x yearly borrow rate / 365, summed over the reserves.' },
    Revenue: { [LABELS.toProtocol]: 'Borrow interest less the interest earned by suppliers.' },
    ProtocolRevenue: { [LABELS.toProtocol]: 'Borrow interest less the interest earned by suppliers.' },
    SupplySideRevenue: { [LABELS.toSuppliers]: 'Supplied amount x oracle price x yearly supply rate / 365, summed over the reserves.' },
  },
};

export default adapter;
