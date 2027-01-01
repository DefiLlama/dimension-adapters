import { Adapter, FetchOptions, FetchResultFees } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";
import { getTrades } from "../helpers/sudoswap-v1";

const PROTOCOL_FEE_LABEL = "Protocol fees";
const PROTOCOL_FEES_TO_SUDOSWAP_LABEL = "Protocol Fees To Sudoswap";
const LP_FEES_TO_LIQUIDITY_PROVIDERS_LABEL = "LP Fees To Liquidity Providers";

const fetch = async (options: FetchOptions): Promise<FetchResultFees> => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const trades = await getTrades(options);
  trades.forEach(({ token, protocolFee, lpFee }) => {
    dailyFees.add(token, protocolFee, PROTOCOL_FEE_LABEL);
    dailyFees.add(token, lpFee, METRIC.LP_FEES);
    dailyRevenue.add(token, protocolFee, PROTOCOL_FEES_TO_SUDOSWAP_LABEL);
    dailySupplySideRevenue.add(
      token,
      lpFee,
      LP_FEES_TO_LIQUIDITY_PROVIDERS_LABEL,
    );
  });

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
    dailySupplySideRevenue,
  };
};

const methodology = {
  Fees: "Protocol and liquidity provider fees charged on NFT trades in Sudoswap v1 pools",
  Revenue: "Protocol fees charged on NFT trades are kept by Sudoswap",
  ProtocolRevenue: "Protocol fees charged on NFT trades are kept by Sudoswap",
  SupplySideRevenue: "Fees earned by liquidity providers on NFT trades, at the rate they set for their pool",
};

const breakdownMethodology = {
  Fees: {
    [PROTOCOL_FEE_LABEL]: "Sudoswap charges a 0.5% fee on NFT trades",
    [METRIC.LP_FEES]: "Fees liquidity providers charge on trades at a rate they set for their pool",
  },
  Revenue: {
    [PROTOCOL_FEES_TO_SUDOSWAP_LABEL]: methodology.Revenue,
  },
  ProtocolRevenue: {
    [PROTOCOL_FEES_TO_SUDOSWAP_LABEL]: methodology.ProtocolRevenue,
  },
  SupplySideRevenue: {
    [LP_FEES_TO_LIQUIDITY_PROVIDERS_LABEL]: methodology.SupplySideRevenue,
  },
};

export default {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ETHEREUM],
  start: "2022-04-28",
  methodology,
  breakdownMethodology,
} satisfies Adapter;
