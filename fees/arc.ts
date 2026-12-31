import { CHAIN } from "../helpers/chains";
import { createEvmChainFeesAdapter, createUrlRpcSenders } from "../helpers/evmChainFees";

// Base and priority fees both go to the block's validator, nothing is burned: https://docs.arc.io/arc/concepts/stable-fee-design
export default createEvmChainFeesAdapter({
  chain: CHAIN.ARC,
  start: "2026-05-16",
  blockChunkSize: 10, // the RPCs below reject or rate-limit JSON-RPC batches over 10 calls
  // archive nodes only: publicnode and blockdaemon prune history
  rpcSenders: createUrlRpcSenders([
    "https://rpc.drpc.mainnet.arc.io",
    "https://rpc.quicknode.mainnet.arc.io",
    "https://rpc.mainnet.arc.io",
  ]),
  revenueShare: 0,
  supplySideRevenueShare: 1,
});
