import { Adapter, FetchOptions } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";

const LHYPE = {
  shareToken: "0x5748ae796AE46A4F1348a1693de4b50560485562",
  accountant: "0xcE621a3CA6F72706678cFF0572ae8d15e5F001c3",
  accountantState: "function accountantState() view returns (address payoutAddress, uint128 feesOwedInBase, uint128 totalSharesLastUpdate, uint96 exchangeRate, uint16 allowedExchangeRateChangeUpper, uint16 allowedExchangeRateChangeLower, uint64 lastUpdateTimestamp, bool isPaused, uint32 minimumUpdateDelayInSeconds, uint16 platformFee)",
};

const BASE_COINGECKO_ID = "hyperliquid";
const YEAR = 365 * 24 * 60 * 60;

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const [totalSupply, stateBefore, stateAfter] = await Promise.all([
    options.toApi.call({ target: LHYPE.shareToken, abi: "erc20:totalSupply" }),
    options.fromApi.call({ target: LHYPE.accountant, abi: LHYPE.accountantState }),
    options.toApi.call({ target: LHYPE.accountant, abi: LHYPE.accountantState }),
  ]);

  const shares = Number(totalSupply) / 1e18;
  const rateBefore = Number(stateBefore.exchangeRate) / 1e18;
  const rateAfter = Number(stateAfter.exchangeRate) / 1e18;

  // the rate is what holders redeem at, so its change is their yield, or their loss when it drops
  const holdersYield = shares * (rateAfter - rateBefore);
  // platformFee is a yearly rate on assets in basis points, paid out of the vault on top of the rate change
  const platformFee = shares * rateAfter * Number(stateAfter.platformFee) / 1e4 * (options.toTimestamp - options.fromTimestamp) / YEAR;

  dailyFees.addCGToken(BASE_COINGECKO_ID, holdersYield, METRIC.ASSETS_YIELDS);
  dailyFees.addCGToken(BASE_COINGECKO_ID, platformFee, METRIC.MANAGEMENT_FEES);
  dailyRevenue.addCGToken(BASE_COINGECKO_ID, platformFee, METRIC.MANAGEMENT_FEES);
  dailySupplySideRevenue.addCGToken(BASE_COINGECKO_ID, holdersYield, METRIC.ASSETS_YIELDS);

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
    Fees: "Yield of the LHYPE vault (exchange rate change times supply), negative when the rate drops, plus the platform fee.",
    Revenue: "Platform fee charged on vault assets, at the yearly rate set in the accountant contract.",
    ProtocolRevenue: "Platform fee charged on vault assets, at the yearly rate set in the accountant contract.",
    SupplySideRevenue: "Yield to LHYPE holders through the exchange rate, negative when the rate drops.",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.ASSETS_YIELDS]: "Change in value of LHYPE shares, negative when the exchange rate drops.",
      [METRIC.MANAGEMENT_FEES]: "Platform fee charged on vault assets.",
    },
    Revenue: {
      [METRIC.MANAGEMENT_FEES]: "Platform fee charged on vault assets.",
    },
    ProtocolRevenue: {
      [METRIC.MANAGEMENT_FEES]: "Platform fee charged on vault assets.",
    },
    SupplySideRevenue: {
      [METRIC.ASSETS_YIELDS]: "Change in value of LHYPE shares, negative when the exchange rate drops.",
    },
  },
  allowNegativeValue: true, // the exchange rate can drop
  fetch,
  chains: [CHAIN.HYPERLIQUID],
  start: "2025-02-18",
};

export default adapter;
