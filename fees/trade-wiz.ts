import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";
import { getSolanaReceived } from "../helpers/token";

const FEE_WALLET = '97VmzkjX9w8gMFS2RnHTSjtMEDbifGXBq9pgosFdFnM'

const fetch = async (options: FetchOptions) => {
  // The fees arrive in SOL. The fee wallet also sells the SOL it has collected, and the USDC and USDT it gets
  // back are not fees. It sells in swaps it sends itself: on 2025-07-17 it swapped 411 SOL for 70,527.73 USDC
  // (3Zetypq7eUhdLVTLfC7YZA6vjbVrNvCiei9HoK8TjPrRwvGX1FmQCLzk7tD4Cz8nZhDhFCrg1f186QWwvB5EwMsW).
  // And it sells through Jupiter limit orders, filled later in transactions it does not take part in: on
  // 2025-07-10 it put 633.01 SOL into an order
  // (3NzviTvJ9J1bZcqnWRmLUxmJjhAidLBL7dWS2HM5MQPaJ4CRnn7ThYWFEDC86v6LCSJhTjZfi2CFaFzPCLqkHrWf)
  // and the fills paid it 101,178.50 USDC.
  const dailyFees = await getSolanaReceived({ options, target: FEE_WALLET, mints: [ADDRESSES.solana.SOL], blacklist_tx_senders: [FEE_WALLET] })
  return { dailyFees, dailyRevenue: dailyFees, dailyProtocolRevenue: dailyFees }
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.SOLANA],
  dependencies: [Dependencies.ALLIUM],
  methodology: {
    Fees: "All trading fees paid by users while using TradeWiz bot.",
    Revenue: "Trading fees are collected by TradeWiz protocol.",
    ProtocolRevenue: "Trading fees are collected by TradeWiz protocol.",
  }
};

export default adapter;
