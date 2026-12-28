import { CHAIN } from "../helpers/chains";
import { createEvmChainFeesAdapter, createUrlRpcSenders } from "../helpers/evmChainFees";

// the explorer's daily fee endpoint returns 403
// gas fees go to the reserve pool, which pays validators and their stakers: https://github.com/kcc-community/KIPs/blob/main/kip-2.md
export default createEvmChainFeesAdapter({
  chain: CHAIN.KCC,
  CGToken: "kucoin-shares",
  start: "2022-06-05",
  blockChunkSize: 100,
  rpcSenders: createUrlRpcSenders(["https://rpc-mainnet.kcc.network", "https://kcc-rpc.com"]),
  revenueShare: 0,
  supplySideRevenueShare: 1,
});
