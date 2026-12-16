import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { addTokensReceived, getETHReceived } from "../helpers/token";

// Dedicated EVM swap-fee collector wallet (strictly separated from CombatDex Pro payments).
// Velora accumulates 0.35% partner fees in its FeeClaimer contract (85% CombatDex / 15% Velora) until claimed to this address.
const EVM_FEE_COLLECTOR = "0xd14593823413D1a1b4eecF48428cCdBA0cA83a19";

const FEE_LABEL = "CombatDex Interface Fees";

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const claimedBalances = options.createBalances();

  // Track claimed ERC-20 partner fees from Velora's FeeClaimer contract
  await addTokensReceived({
    options,
    targets: [EVM_FEE_COLLECTOR],
    balances: claimedBalances,
  });

  // Track claimed native ETH partner fees
  await getETHReceived({
    options,
    targets: [EVM_FEE_COLLECTOR],
    balances: claimedBalances,
  });

  dailyFees.addBalances(claimedBalances, FEE_LABEL);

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
  chains: [CHAIN.ETHEREUM],
  start: "2026-12-16",
  dependencies: [Dependencies.ALLIUM],
  methodology: {
    Fees: "CombatDex charges a 0.35% standard interface fee on supported swaps routed via Velora after a wallet's free first swap (0.00% for CombatDex Pro subscribers). Velora retains 15% of partner fees and allocates 85% to CombatDex.",
    Revenue: "100% of CombatDex's claimed 85% share of interface fees goes to the dedicated protocol fee treasury wallet.",
    ProtocolRevenue: "100% of CombatDex's claimed 85% share of interface fees goes to the dedicated protocol fee treasury wallet.",
  },
  breakdownMethodology: {
    Fees: {
      [FEE_LABEL]: "Claimed 0.35% interface fees routed via Velora partner fee settlement.",
    },
    Revenue: {
      [FEE_LABEL]: "Net interface fees retained by CombatDex treasury.",
    },
    ProtocolRevenue: {
      [FEE_LABEL]: "Net interface fees retained by CombatDex treasury.",
    },
  },
};

export default adapter;
