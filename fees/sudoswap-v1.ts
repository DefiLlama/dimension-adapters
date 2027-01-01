import * as sdk from "@defillama/sdk";
import { Adapter, FetchOptions, FetchResultFees } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";
import { FACTORY, getTrades } from "../helpers/sudoswap-v1";
import { addTokensReceived } from "../helpers/token";

const PROTOCOL_FEE_LABEL = "Protocol fees";
const PROTOCOL_FEES_TO_SUDOSWAP_LABEL = "Protocol Fees To Sudoswap";
const LP_FEES_TO_LIQUIDITY_PROVIDERS_LABEL = "LP Fees To Liquidity Providers";

// The factory holds protocol fees until withdrawal. ETH deposits pass through to the pool in the same transaction.
const getProtocolFees = async (options: FetchOptions) => {
  const { fromApi, toApi, createBalances } = options;
  const [startBalance, endBalance] = await Promise.all(
    [fromApi, toApi].map(async ({ chain, block }) => {
      const { output } = await sdk.api2.eth.getBalance({
        target: FACTORY,
        chain,
        block: block as number,
      });
      return BigInt(output);
    }),
  );

  // Withdrawals empty the factory, so the remaining balance is new fees.
  const isWithdrawn = endBalance < startBalance;
  const protocolFees = createBalances();
  protocolFees.addGasToken(
    isWithdrawn ? endBalance : endBalance - startBalance,
  );

  // ERC-20 deposits bypass the factory, so all incoming tokens are fees.
  await addTokensReceived({ options, target: FACTORY, balances: protocolFees });
  return protocolFees;
};

const fetch = async (options: FetchOptions): Promise<FetchResultFees> => {
  const dailyFees = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const protocolFees = await getProtocolFees(options);
  dailyFees.addBalances(protocolFees, PROTOCOL_FEE_LABEL);

  const trades = await getTrades(options);
  trades.forEach(({ token, lpFee }) => {
    dailyFees.add(token, lpFee, METRIC.LP_FEES);
    dailySupplySideRevenue.add(
      token,
      lpFee,
      LP_FEES_TO_LIQUIDITY_PROVIDERS_LABEL,
    );
  });

  return {
    dailyFees,
    dailyRevenue: protocolFees.clone(1, PROTOCOL_FEES_TO_SUDOSWAP_LABEL),
    dailyProtocolRevenue: protocolFees.clone(
      1,
      PROTOCOL_FEES_TO_SUDOSWAP_LABEL,
    ),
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
