import { CHAIN } from "../helpers/chains";
import { createEvmChainFeesAdapter, createUrlRpcSenders } from "../helpers/evmChainFees";

// 70% to validators, 30% burned: https://vinu.gitbook.io/vinuchain/whitepaper/whitepaper/vinuchain-coin-vc (7.3).
// Same as contractCommission() on the SFC contract, hardcoded because rpc.vinuchain.org has no past state.
export default createEvmChainFeesAdapter({
  chain: CHAIN.VINUCHAIN,
  CGToken: "vinuchain",
  blockChunkSize: 100, // rpc.vinuchain.org rejects JSON-RPC batches of 200+ calls with "batch too large"
  // the sdk list also has 207.rpc.thirdweb.com, which fails every call and makes the helper stop batching
  rpcSenders: createUrlRpcSenders(["https://rpc.vinuchain.org"]),
  revenueShare: 0.3,
  holdersRevenueShare: 0.3,
  supplySideRevenueShare: 0.7,
});
