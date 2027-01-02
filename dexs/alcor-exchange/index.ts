import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import fetchURL from "../../utils/fetchURL";

// Alcor Exchange: concentrated liquidity AMM (swap.alcor) and an orderbook DEX on
// each Antelope chain. Alcor's indexer aggregates both into hourly buckets, each
// trade valued in USD through the pool's priced side; the endpoint sums the
// buckets of any [start_time, end_time) window.
// Hourly history is available from 2023-06-29 on every chain.
const chainConfig: Record<string, { api: string; start: string }> = {
  [CHAIN.WAX]: { api: "https://wax.alcor.exchange", start: "2023-06-29" },
  [CHAIN.PROTON]: { api: "https://proton.alcor.exchange", start: "2023-06-29" },
  [CHAIN.EOS]: { api: "https://eos.alcor.exchange", start: "2023-06-29" },
  [CHAIN.TELOS]: { api: "https://telos.alcor.exchange", start: "2023-06-29" },
};

interface IVolume {
  swapVolume: number;
  spotVolume: number;
  swapFees: number;
  swapProtocolFees: number;
  spotFees: number;
}

const fetch = async (options: FetchOptions) => {
  const { api } = chainConfig[options.chain];
  const url = `${api}/api/v2/analytics/volume?start_time=${options.startTimestamp}&end_time=${options.endTimestamp}`;
  const { swapVolume, spotVolume, swapFees, swapProtocolFees, spotFees }: IVolume = await fetchURL(url);

  const dailyVolume = options.createBalances();
  dailyVolume.addUSDValue(swapVolume, "AMM Swaps");
  dailyVolume.addUSDValue(spotVolume, "Orderbook Trades");

  const dailyFees = options.createBalances();
  dailyFees.addUSDValue(swapFees, "AMM Swap Fees");
  dailyFees.addUSDValue(spotFees, "Orderbook Fees");

  const dailyRevenue = options.createBalances();
  dailyRevenue.addUSDValue(swapProtocolFees, "AMM Swap Fees To Protocol");
  dailyRevenue.addUSDValue(spotFees, "Orderbook Fees To Protocol");

  const dailySupplySideRevenue = options.createBalances();
  dailySupplySideRevenue.addUSDValue(swapFees - swapProtocolFees, "AMM Swap Fees To LPs");

  return { dailyVolume, dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue, dailySupplySideRevenue };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  methodology: {
    Volume: "USD value of swaps on Alcor's concentrated liquidity pools plus trades matched on its orderbook.",
    Fees: "All fees paid by traders: swap fees on the concentrated liquidity pools, at each pool's fee tier, plus orderbook trading fees.",
    Revenue: "The protocol's share of swap fees in the pools where it is switched on (1/N of the fee, N = the pool's feeProtocol at the time), plus all orderbook fees.",
    ProtocolRevenue: "All revenue goes to the Alcor project. There is no Alcor token, so nothing goes to holders.",
    SupplySideRevenue: "Swap fees kept by liquidity providers.",
  },
  breakdownMethodology: {
    Volume: {
      "AMM Swaps": "Swaps routed through the swap.alcor concentrated liquidity pools.",
      "Orderbook Trades": "Orders matched on the Alcor orderbook contract.",
    },
    Fees: {
      "AMM Swap Fees": "Swap fees paid by traders on the swap.alcor pools.",
      "Orderbook Fees": "Fees paid by both sides of orderbook trades, at each market's fee.",
    },
    Revenue: {
      "AMM Swap Fees To Protocol": "The protocol's share of swap fees, in the pools where it is switched on.",
      "Orderbook Fees To Protocol": "All orderbook trading fees.",
    },
    ProtocolRevenue: {
      "AMM Swap Fees To Protocol": "The protocol's share of swap fees, in the pools where it is switched on.",
      "Orderbook Fees To Protocol": "All orderbook trading fees.",
    },
    SupplySideRevenue: {
      "AMM Swap Fees To LPs": "Swap fees left to liquidity providers after the protocol's share.",
    },
  },
};

export default adapter;
