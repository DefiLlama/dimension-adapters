import { CHAIN } from "../helpers/chains";
import { createEvmChainFeesAdapter, createUrlRpcSenders } from "../helpers/evmChainFees";

// Fees are credited to masternodes, not burned (checked in block 116047203).
export default createEvmChainFeesAdapter({
  chain: CHAIN.TOMOCHAIN,
  CGToken: "tomochain",
  // rpc.viction.xyz takes 500-block batches (3-6 s each), viction.drpc.org rejects batches above 3 calls
  rpcSenders: createUrlRpcSenders(["https://rpc.viction.xyz", "https://viction.drpc.org"]),
  rpcTimeoutMs: 30_000,
  revenueShare: 0,
  supplySideRevenueShare: 1,
  feeHistoryScreenSize: 100,
});
