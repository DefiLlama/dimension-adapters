import * as sdk from "@defillama/sdk";
import { Adapter, FetchOptions, FetchResultFees } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { addTokensReceived } from "../helpers/token";

const PROTOCOL_FEE_LABEL = "Protocol fees";
const FACTORY = '0xb16c1342E617A5B6E4b631EB114483FDB289c0A4';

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
  const protocolFees = await getProtocolFees(options);
  dailyFees.addBalances(protocolFees, PROTOCOL_FEE_LABEL);
  return { dailyFees, dailyRevenue: dailyFees, }
}

const methodology = {
  Fees: "Protocol fees collected on NFT trades through sudoswap AMM pools",
  Revenue: "All protocol fees are retained by sudoswap"
}

const breakdownMethodology = {
  Fees: {
    [PROTOCOL_FEE_LABEL]: "Protocol fees charged on NFT trades executed through sudoswap's automated market maker pools"
  },
  Revenue: {
    [PROTOCOL_FEE_LABEL]: "All protocol fees from NFT trades are retained by the sudoswap protocol"
  }
}

const adapter: Adapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ETHEREUM],
  start: '2022-04-28',
  methodology,
  breakdownMethodology
};

export default adapter;
