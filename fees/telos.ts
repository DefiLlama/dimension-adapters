import { CHAIN } from "../helpers/chains";
import { createEvmChainFeesAdapter, createUrlRpcSenders } from "../helpers/evmChainFees";

// teloscan.io daily stats end at 2026-12-01, so gas fees are summed from RPC receipts.
// eosio.evm sweeps fees to fees.evm → eosio.token::retire; 2026 sweeps: 99.2% burned, rest bought RAM for eosio.evm.
export default createEvmChainFeesAdapter({
  chain: CHAIN.TELOS,
  CGToken: "telos",
  start: "2026-01-01",
  feeHistoryScreenSize: 100,
  blockChunkSize: 100,
  rpcSenders: createUrlRpcSenders(["https://rpc.telos.net", "https://rpc1.us.telos.net/evm"]), // only Telos nodes accept JSON-RPC batches
  revenueShare: 0.99,
  holdersRevenueShare: 0.99,
  supplySideRevenueShare: 0.01,
});
