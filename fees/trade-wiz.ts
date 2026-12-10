import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";
import { getSolanaReceived } from "../helpers/token";

const FEE_WALLET = '97VmzkjX9w8gMFS2RnHTSjtMEDbifGXBq9pgosFdFnM'

const fetch = async (options: FetchOptions) => {
  // fees arrive in SOL; skip the wallet's own SOL sales (swaps, limit-order fills) and cancelled-order refunds
  const dailyFees = await getSolanaReceived({ options, target: FEE_WALLET, mints: [ADDRESSES.solana.SOL], blacklist_tx_senders: [FEE_WALLET], blacklist_signers: [FEE_WALLET] })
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
