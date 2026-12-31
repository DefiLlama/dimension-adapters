import { Adapter, FetchOptions } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";

const WHLP = {
  shareToken: "0x1359b05241cA5076c9F59605214f4F84114c0dE8",
  accountant: "0x470bd109A24f608590d85fc1f5a4B6e625E8bDfF",
  accountantAbi: "function getRate() view returns (uint256)",
  erDecimals: 1e6,
  shareDecimals: 1e6,
  performanceFeeRate: 0.10, // performance fee in https://docs.loopingcollective.org/products/wrapped-hlp, not an on-chain setting
};

const BASE_COINGECKO_ID = "usdt0";

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const [totalSharesRaw, erBefore, erAfter] = await Promise.all([
    options.api.call({ target: WHLP.shareToken, abi: "function totalSupply() view returns (uint256)" }),
    options.fromApi.call({ target: WHLP.accountant, abi: WHLP.accountantAbi }),
    options.toApi.call({ target: WHLP.accountant, abi: WHLP.accountantAbi }),
  ]);

  const shares = Number(totalSharesRaw) / WHLP.shareDecimals;
  const vaultYield = shares * (Number(erAfter) - Number(erBefore)) / WHLP.erDecimals;
  // a drop in the share price is a loss of the holders; the performance fee is only taken on a gain
  const performanceFee = Math.max(vaultYield, 0) * WHLP.performanceFeeRate;
  const holdersYield = vaultYield - performanceFee;

  dailyFees.addCGToken(BASE_COINGECKO_ID, holdersYield, METRIC.ASSETS_YIELDS);
  dailyFees.addCGToken(BASE_COINGECKO_ID, performanceFee, METRIC.PERFORMANCE_FEES);
  dailySupplySideRevenue.addCGToken(BASE_COINGECKO_ID, holdersYield, METRIC.ASSETS_YIELDS);
  dailyRevenue.addCGToken(BASE_COINGECKO_ID, performanceFee, METRIC.PERFORMANCE_FEES);

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  };
};

const adapter: Adapter = {
  version: 2,
  pullHourly: true,
  methodology: {
    Fees: "Change in value of all WHLP shares (share price change times supply) from HLP and the vault's strategies, negative when HLP loses money.",
    Revenue: "10% performance fee on gains, for Looping Collective.",
    ProtocolRevenue: "10% performance fee on gains, for Looping Collective.",
    SupplySideRevenue: "Yield to WHLP holders after the performance fee, negative when HLP loses money.",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.ASSETS_YIELDS]: "Change in value of WHLP shares after the performance fee, negative when HLP loses money.",
      [METRIC.PERFORMANCE_FEES]: "10% of the gain in value of WHLP shares.",
    },
    Revenue: {
      [METRIC.PERFORMANCE_FEES]: "10% performance fee on gains, for Looping Collective.",
    },
    ProtocolRevenue: {
      [METRIC.PERFORMANCE_FEES]: "10% performance fee on gains, for Looping Collective.",
    },
    SupplySideRevenue: {
      [METRIC.ASSETS_YIELDS]: "Yield to WHLP holders after the performance fee, negative when HLP loses money.",
    },
  },
  allowNegativeValue: true, // the WHLP share price drops when HLP loses money
  fetch,
  chains: [CHAIN.HYPERLIQUID],
  start: "2025-06-18",
};

export default adapter;
