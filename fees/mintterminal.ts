import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";
import { getSolanaReceived } from "../helpers/token";

const PROTOCOL_FEE_COLLECTOR = "wxiF32e2Ymqa9AkcgvbDAD1NLEbiPBwHUPh193ksPt9";

const fetch = async (options: FetchOptions) => {
  const dailyFees = await getSolanaReceived({
    options,
    target: PROTOCOL_FEE_COLLECTOR,
    mints: [ADDRESSES.solana.SOL],
    blacklists: [PROTOCOL_FEE_COLLECTOR],
    blacklist_signers: [PROTOCOL_FEE_COLLECTOR],
  });

  return {
    dailyFees,
    dailyRevenue: dailyFees,
    dailyProtocolRevenue: dailyFees,
  };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.SOLANA],
  start: "2026-11-28",
  dependencies: [Dependencies.ALLIUM],
  isExpensiveAdapter: true,
  methodology: {
    Fees: "Protocol share of MintTerminal fees collected in SOL across bonding curve swaps (1.0% total fee: 40% protocol / 30% affiliate / 20% creator / 10% trader cashback on referred trades; 80% protocol / 20% creator unreferred), post-graduation Raydium chart swaps (0.80% MintTerminal fee), MintSwap Jupiter swaps, and 2.0 SOL graduation fees.",
    Revenue: "All SOL fees routed to MintTerminal's protocol fee collector.",
    ProtocolRevenue: "All SOL fees routed to MintTerminal's protocol fee collector.",
  },
};

export default adapter;
