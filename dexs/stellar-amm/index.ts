import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { getStellarTrades, StellarTradeType } from "../../helpers/stellarTrades";

// The liquidity pools built into the Stellar protocol. The fee is part of each pool (liquidity_pool_fee in basis points; the
// protocol only allows 30, https://github.com/stellar/stellar-protocol/blob/master/core/cap-0038.md) and stays in the pool for its liquidity providers.
const fetch = async (options: FetchOptions) => {
  const { volume, fees } = await getStellarTrades(options, StellarTradeType.LIQUIDITY_POOL);
  const dailyFees = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  dailyFees.addBalances(fees, METRIC.SWAP_FEES);
  dailySupplySideRevenue.addBalances(fees, METRIC.LP_FEES);
  return {
    dailyVolume: volume,
    dailyFees,
    dailyUserFees: dailyFees,
    dailyRevenue: 0,
    dailyProtocolRevenue: 0,
    dailySupplySideRevenue,
  };
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.STELLAR],
  start: "2021-11-03",
  dependencies: [Dependencies.DUNE],
  isExpensiveAdapter: true,
  methodology: {
    Volume: "One side of every swap through Stellar's built-in liquidity pools that has XLM, USDC or another listed liquid asset on it, each matched by code and issuer.",
    Fees: "The 0.30% fee charged on every swap, as set on each pool.",
    UserFees: "The 0.30% fee charged on every swap, as set on each pool.",
    Revenue: "Stellar's built-in pools pay nothing to a protocol.",
    ProtocolRevenue: "Stellar's built-in pools pay nothing to a protocol.",
    SupplySideRevenue: "All swap fees, kept in the pool for its liquidity providers.",
  },
  breakdownMethodology: {
    Fees: { [METRIC.SWAP_FEES]: "The fee charged on every swap, as set on each pool." },
    UserFees: { [METRIC.SWAP_FEES]: "The fee charged on every swap, as set on each pool." },
    SupplySideRevenue: { [METRIC.LP_FEES]: "All swap fees, kept in the pool for its liquidity providers." },
  },
};

export default adapter;
