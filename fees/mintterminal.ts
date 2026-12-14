import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";
import { getSolanaReceived } from "../helpers/token";

// Protocol fee collector and upgrade authority for MintTerminal on Solana
// Program ID: cbVU2Yavor2XCxK8bnXoLjd1Lw11JngQAnkKjTu9PL3 | Docs: https://mintterminal.app/docs
const PROTOCOL_FEE_COLLECTOR = "wxiF32e2Ymqa9AkcgvbDAD1NLEbiPBwHUPh193ksPt9";
const PROTOCOL_FEES = "Protocol Swap & Graduation Fees";

const fetch = async (options: FetchOptions) => {
  const received = await getSolanaReceived({
    options,
    target: PROTOCOL_FEE_COLLECTOR,
    mints: [ADDRESSES.solana.SOL],
    blacklists: [PROTOCOL_FEE_COLLECTOR],
    blacklist_signers: [PROTOCOL_FEE_COLLECTOR],
  });

  const dailyFees = options.createBalances();
  dailyFees.addBalances(received, PROTOCOL_FEES);

  return {
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue: dailyFees.clone(),
    dailyProtocolRevenue: dailyFees.clone(),
  };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.SOLANA],
  start: "2026-11-28", // Mainnet deployment date of cbVU2Yavor2XCxK8bnXoLjd1Lw11JngQAnkKjTu9PL3
  dependencies: [Dependencies.ALLIUM],
  isExpensiveAdapter: true,
  methodology: {
    Fees: "SOL protocol fees paid to MintTerminal's protocol fee collector across bonding curve swaps, post-graduation Raydium chart swaps, MintSwap swaps, and token graduations.",
    UserFees: "SOL protocol fees paid by users to MintTerminal's protocol fee collector.",
    Revenue: "All tracked SOL protocol fees are retained as MintTerminal protocol revenue.",
    ProtocolRevenue: "SOL received by MintTerminal's dedicated protocol fee collector.",
  },
  breakdownMethodology: {
    Fees: {
      [PROTOCOL_FEES]: "SOL protocol fees received by MintTerminal's protocol fee collector from external addresses.",
    },
    UserFees: {
      [PROTOCOL_FEES]: "SOL protocol fees paid by users to MintTerminal's protocol fee collector.",
    },
    Revenue: {
      [PROTOCOL_FEES]: "Protocol fees retained by MintTerminal.",
    },
    ProtocolRevenue: {
      [PROTOCOL_FEES]: "Protocol fees retained by MintTerminal's protocol treasury.",
    },
  },
};

export default adapter;
