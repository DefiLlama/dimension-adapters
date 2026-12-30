import { SimpleAdapter, FetchOptions } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { get1MonthTBillYield } from "../../helpers/treasuryYield";

const FDIT = "0x48ab4e39ac59f4e88974804b04a991b3a402717f";
// Net annual fund expenses in the SEC prospectus (FYOXX)
const NET_EXPENSE_RATIO = 0.002;

const fetch = async (options: FetchOptions) => {
  const tBillYield = await get1MonthTBillYield(options.dateString);
  const supply = await options.fromApi.call({
    target: FDIT,
    abi: "erc20:totalSupply",
  });
  const fditSupply = Number(supply) / 1e18;

  const dailyDividends = fditSupply * (tBillYield / 100 - NET_EXPENSE_RATIO) / 365;
  const dailyFundFees = fditSupply * NET_EXPENSE_RATIO / 365;

  const dailyFees = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const dailyRevenue = options.createBalances();

  dailyFees.addUSDValue(dailyDividends, METRIC.ASSETS_YIELDS);
  dailyFees.addUSDValue(dailyFundFees, METRIC.MANAGEMENT_FEES);
  dailySupplySideRevenue.addUSDValue(dailyDividends, METRIC.ASSETS_YIELDS);
  dailyRevenue.addUSDValue(dailyFundFees, METRIC.MANAGEMENT_FEES);

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  };
};

const methodology = {
  Fees: "Estimated daily dividends earned by FDIT holders plus fund expenses accrued by Fidelity Treasury Digital Fund - OnChain Class.",
  Revenue: "Net annual operating expenses after fee waivers or reimbursements, accrued daily on FDIT AUM.",
  ProtocolRevenue: "Net annual operating expenses after fee waivers or reimbursements, accrued daily on FDIT AUM.",
  SupplySideRevenue: "Daily dividends earned by FDIT holders, estimated from the 1-month US Treasury bill yield minus fund expenses, on start-of-day FDIT supply.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.ASSETS_YIELDS]: "Daily dividends earned by FDIT holders, estimated from the 1-month US Treasury bill yield minus fund expenses.",
    [METRIC.MANAGEMENT_FEES]: "Net fund expenses accrued daily using Fidelity's expense ratio.",
  },
  Revenue: {
    [METRIC.MANAGEMENT_FEES]: "Net fund expenses accrued daily to Fidelity using Fidelity's expense ratio.",
  },
  ProtocolRevenue: {
    [METRIC.MANAGEMENT_FEES]: "Net fund expenses accrued daily to Fidelity using Fidelity's expense ratio.",
  },
  SupplySideRevenue: {
    [METRIC.ASSETS_YIELDS]: "Daily dividends earned by FDIT holders, estimated from the 1-month US Treasury bill yield minus fund expenses.",
  },
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.ETHEREUM],
  start: "2025-08-04",
  methodology,
  breakdownMethodology,
};

export default adapter;
