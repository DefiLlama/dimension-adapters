import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { addTokensReceived, getETHReceived, getSolanaReceived } from "../../helpers/token";

// CombatDex treasury fee-collector wallets configured in the CombatDex.io interface
// EVM collector receives 0.35% Velora partner fees; Solana collector receives 0.35% Jupiter swap fees
const EVM_FEE_COLLECTOR = "0xE1B23F2497BF9ff0E6aA30d32e2C0d9997fed612";
const SOLANA_FEE_COLLECTOR = "DrACH2dwfjMQbGfexNpDQ4kTUFnktZZCB7Kcad7nxndP";

const FEE_LABEL = "CombatDex Interface Fees";

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();

  if (options.chain === CHAIN.SOLANA) {
    const solanaFees = await getSolanaReceived({
      options,
      target: SOLANA_FEE_COLLECTOR,
    });
    dailyFees.addBalances(solanaFees, FEE_LABEL);
  } else {
    const evmBalances = options.createBalances();
    await addTokensReceived({
      options,
      targets: [EVM_FEE_COLLECTOR],
      balances: evmBalances,
    });
    await getETHReceived({
      options,
      targets: [EVM_FEE_COLLECTOR],
      balances: evmBalances,
    });
    dailyFees.addBalances(evmBalances, FEE_LABEL);
  }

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
  chains: [
    CHAIN.ETHEREUM,
    CHAIN.BASE,
    CHAIN.ARBITRUM,
    CHAIN.POLYGON,
    CHAIN.BSC,
    CHAIN.SOLANA,
  ],
  start: "2026-12-01",
  methodology: {
    Fees: "CombatDex charges a 0.35% standard interface fee on supported EVM (Velora) and Solana (Jupiter) routes after a wallet's free first swap (0.00% for CombatDex Pro subscribers).",
    Revenue: "100% of collected 0.35% interface fees go to the CombatDex protocol treasury wallets.",
    ProtocolRevenue: "100% of collected 0.35% interface fees go to the CombatDex protocol treasury wallets.",
  },
  breakdownMethodology: {
    Fees: {
      [FEE_LABEL]: "0.35% interface fee collected on non-custodial swaps routed via Velora (EVM) and Jupiter (Solana).",
    },
    Revenue: {
      [FEE_LABEL]: "0.35% interface fee retained by CombatDex protocol treasury wallets.",
    },
    ProtocolRevenue: {
      [FEE_LABEL]: "0.35% interface fee retained by CombatDex protocol treasury wallets.",
    },
  },
};

export default adapter;
