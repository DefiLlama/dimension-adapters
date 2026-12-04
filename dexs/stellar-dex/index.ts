import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { getStellarTrades, StellarTradeType } from "../../helpers/stellarTrades";

// The order book built into the Stellar protocol. It charges no fee of its own, only the network's transaction fee,
// which the Stellar chain adapter counts.
const fetch = async (options: FetchOptions) => {
  const { volume } = await getStellarTrades(options, StellarTradeType.ORDER_BOOK);
  return { dailyVolume: volume };
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.STELLAR],
  // Dune has trades from 2016 on, but early days can be one thin pair traded back and forth (e.g. 2018-06-15), so the
  // history starts when USDC launched on Stellar
  start: "2021-02-01",
  dependencies: [Dependencies.DUNE],
  isExpensiveAdapter: true,
  methodology: {
    Volume: "One side of every fill on Stellar's built-in order book that has XLM, USDC or another listed liquid asset on it, each matched by code and issuer. Fills against an offer of an asset's own issuer are issuance or redemption and are left out, as are fills with no listed asset.",
  },
};

export default adapter;
