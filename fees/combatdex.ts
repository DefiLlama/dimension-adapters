import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { addTokensReceived, getETHReceived } from "../helpers/token";

// Dedicated EVM swap-fee collector wallet (strictly separated from CombatDex Pro payments)
const EVM_FEE_COLLECTOR = "0xd14593823413D1a1b4eecF48428cCdBA0cA83a19";

// Velora Augustus Fee Vault contract on Ethereum Mainnet (verified in tx 0x1d0a7031b74cad8004e7168c806528e1172b4c15f70858e7fce9c39beb2a02d9)
const VELORA_FEE_VAULT = "0x00700052c0608F670705380a4900e0a8080010CC";

const GROSS_FEE_LABEL = "CombatDex Interface Fees";
const PROTOCOL_SHARE_LABEL = "CombatDex Protocol Share (85%)";
const VELORA_SHARE_LABEL = "Velora Partner Protocol Share (15%)";

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const claimedBalances = options.createBalances();

  // Only count ERC-20 partner fee claims originating from Velora's Augustus Fee Vault
  await addTokensReceived({
    options,
    targets: [EVM_FEE_COLLECTOR],
    fromAddressFilter: VELORA_FEE_VAULT,
    balances: claimedBalances,
  });

  // Only count native ETH partner fee claims originating from Velora's Augustus Fee Vault
  await getETHReceived({
    options,
    targets: [EVM_FEE_COLLECTOR],
    fromSenders: [VELORA_FEE_VAULT],,
    balances: claimedBalances,
  });

  // Velora Market partner split: 85% claimed by CombatDex (Revenue), 15% retained by Velora (SupplySideRevenue).
  // Reconstruct 100% gross interface fee (claimed / 0.85) so dailyFees = dailyRevenue + dailySupplySideRevenue.
  const grossBalances = claimedBalances.clone(100 / 85);
  const veloraShareBalances = grossBalances.clone(0.15);

  dailyFees.addBalances(grossBalances, GROSS_FEE_LABEL);
  dailyRevenue.addBalances(claimedBalances, PROTOCOL_SHARE_LABEL);
  dailySupplySideRevenue.addBalances(veloraShareBalances, VELORA_SHARE_LABEL);

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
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
    Fees: "Total 0.35% user interface fees charged on swaps routed via Velora after a wallet's free first swap (0.00% for CombatDex Pro subscribers), reconstructed from verified Velora Augustus Fee Vault claims (85% CombatDex share + 15% Velora share).",
    Revenue: "85% share of collected 0.35% interface fees claimed by the CombatDex protocol fee wallet from Velora's Augustus Fee Vault.",
    ProtocolRevenue: "85% share of collected 0.35% interface fees claimed by the CombatDex protocol fee wallet from Velora's Augustus Fee Vault.",
    SupplySideRevenue: "15% partner protocol share of the 0.35% interface fee retained by Velora.",
  },
  breakdownMethodology: {
    Fees: {
      [GROSS_FEE_LABEL]: "Gross 0.35% interface fees paid by users on supported Velora swap routes.",
    },
    Revenue: {
      [PROTOCOL_SHARE_LABEL]: "85% net share of interface fees claimed by CombatDex treasury.",
    },
    ProtocolRevenue: {
      [PROTOCOL_SHARE_LABEL]: "85% net share of interface fees claimed by CombatDex treasury.",
    },
    SupplySideRevenue: {
      [VELORA_SHARE_LABEL]: "15% partner share of interface fees retained by Velora.",
    },
  },
};

export default adapter;
