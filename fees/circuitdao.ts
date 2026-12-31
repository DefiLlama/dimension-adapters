import { FetchOptions } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { postURL } from "../utils/fetchURL";

const API = "https://api.circuitdao.com";
const MCAT = 1000; // 1 BYC = 1000 mBYC; BYC is pegged 1:1 to USD
const DISCOUNT_FACTOR_PRECISION = 1e10;
const MINUTES_IN_DAY = 1440;

const STABILITY_FEES = "Stability Fees";

const fetch = async (options: FetchOptions) => {
  const [vaults, { implemented_statutes }] = await Promise.all([
    postURL(`${API}/vaults`, {}),
    postURL(`${API}/statutes`, {}),
  ]);

  const outstandingDebt = vaults.reduce((total: number, vault: any) => total + vault.debt_owed_to_vault, 0) / MCAT;
  const feeFactorPerMinute = implemented_statutes.STABILITY_FEE_DF / DISCOUNT_FACTOR_PRECISION;
  const dailyFeeRate = feeFactorPerMinute ** MINUTES_IN_DAY - 1;
  if (!outstandingDebt || !Number.isFinite(dailyFeeRate)) throw new Error("[circuitdao] missing vault debt or stability fee rate");

  const dailyFees = options.createBalances();
  dailyFees.addUSDValue(outstandingDebt * dailyFeeRate, STABILITY_FEES);

  return { dailyFees };
};

export default {
  version: 1,
  fetch,
  runAtCurrTime: true, // the API's stats history stopped on 2026-08-25, only live vault debt is available
  skipBreakdownValidation: true, // total savings deposits are not exposed, so the savings interest cost is unknown
  chains: [CHAIN.CHIA],
  methodology: {
    Fees: "One day of stability fees accrued on outstanding BYC debt at the current stability fee rate",
  },
  breakdownMethodology: {
    Fees: {
      [STABILITY_FEES]: "Stability fees accrued on outstanding vault debt, compounded per minute at the current rate",
    },
  },
};
