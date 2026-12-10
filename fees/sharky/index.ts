import { FetchOptions, SimpleAdapter, Dependencies } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { getSolanaReceived } from "../../helpers/token";

/**
 * Sharky Protocol Fee Wallet Address
 * Source: https://dune.com/queries/1939620
 * Official Sharkify Dune dashboard containing the protocol fee collection address
 */
const FEE_WALLET = "feegKBq3GAfqs9G6muPjdn8xEEZhALLTr2xsigDyxnV";

const fetch = async (options: FetchOptions) => {
  // The fee wallet also sells the SOL it has collected, and what it gets back is not a fee: on 2026-04-30 it
  // swapped 195 SOL for 16,132.67 USDC
  // (6W3k4gY8N6UmqGi9NYwRhEVbBr3crDgNtMbhFcFd98RR8Ab8Vcr3UPrmdFKdvHuoY3WVjecwKkR5phfG1HeSfz7).
  const dailyFees = await getSolanaReceived({
    options,
    target: FEE_WALLET,
    blacklist_tx_senders: [FEE_WALLET],
  });

  return {
    dailyFees,
    dailyRevenue: dailyFees,
    dailyProtocolRevenue: dailyFees,
  };
};

const methodology = {
  Fees: "Tracks SOL received by the protocol fee wallet (feegKBq3GAfqs9G6muPjdn8xEEZhALLTr2xsigDyxnV)",
  Revenue: "All SOL received is considered revenue",
  ProtocolRevenue: "All the revenue goes to protocol",
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.SOLANA],
  start: '2022-12-01',
  methodology,
  dependencies: [Dependencies.ALLIUM],
};

export default adapter;