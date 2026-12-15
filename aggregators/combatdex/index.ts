import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { addTokensReceived, getETHReceived, getSolanaReceived } from "../../helpers/token";

const EVM_FEE_COLLECTOR = "0xE1B23F2497BF9ff0E6aA30d32e2C0d9997fed612";
const SOLANA_FEE_COLLECTOR = "DrACH2dwfjMQbGfexNpDQ4kTUFnktZZCB7Kcad7nxndP";

// Interface fee rate is 0.35% (0.0035) on standard swaps
const INTERFACE_FEE_RATE = 0.0035;

const fetchEvm = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();

  // Track ERC-20 partner fee transfers received from Velora
  await addTokensReceived({
    options,
    targets: [EVM_FEE_COLLECTOR],
    balances: dailyFees,
  });

  // Track native gas token (ETH / POL / BNB) fee transfers
  await getETHReceived({
    options,
    targets: [EVM_FEE_COLLECTOR],
    balances: dailyFees,
  });

  // Derive swap volume from the 0.35% interface fee collected
  const dailyVolume = dailyFees.clone(1 / INTERFACE_FEE_RATE);

  return {
    dailyVolume,
    dailyFees,
    dailyRevenue: dailyFees,
    dailyProtocolRevenue: dailyFees,
  };
};

const fetchSolana = async (options: FetchOptions) => {
  const dailyFees = await getSolanaReceived({
    options,
    target: SOLANA_FEE_COLLECTOR,
  });

  const dailyVolume = dailyFees.clone(1 / INTERFACE_FEE_RATE);

  return {
    dailyVolume,
    dailyFees,
    dailyRevenue: dailyFees,
    dailyProtocolRevenue: dailyFees,
  };
};

const adapter: SimpleAdapter = {
  version: 2,
  adapter: {
    [CHAIN.ETHEREUM]: {
      fetch: fetchEvm,
      start: "2026-12-01",
    },
    [CHAIN.BASE]: {
      fetch: fetchEvm,
      start: "2026-12-01",
    },
    [CHAIN.ARBITRUM]: {
      fetch: fetchEvm,
      start: "2026-12-01",
    },
    [CHAIN.POLYGON]: {
      fetch: fetchEvm,
      start: "2026-12-01",
    },
    [CHAIN.BSC]: {
      fetch: fetchEvm,
      start: "2026-12-01",
    },
    [CHAIN.SOLANA]: {
      fetch: fetchSolana,
      start: "2026-12-01",
    },
  },
  methodology: {
    Fees: "CombatDex charges a 0.35% standard interface fee on supported EVM (Velora) and Solana (Jupiter) routes after a wallet's free first swap (0.00% for CombatDex Pro subscribers).",
    Revenue: "100% of collected 0.35% interface fees go to the CombatDex protocol treasury wallets.",
    Volume: "Swap volume is derived from on-chain 0.35% interface fees received by the designated Solana and EVM fee-collector addresses.",
  },
};

export default adapter;
