import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { queryHyperliquidSpotDeployerFeesV2 } from "../helpers/hyperliquid-v2";

// Mirrors DefiLlama/dimension-adapters/fees/wagyu-hyperliquid-deployer.ts.
// XBTC (HIP-1 #1340, spot pair @1195, deployerTradingFeeShare = "1.0") receives 50% of
// base-asset (buy-side) spot trading fees paid in XBTC on HyperCore.
const XBTC_TOKENS: Record<string, string> = {
  XBTC: "bitcoin",
};

const METRICS = {
  SpotFees: "Spot Trading Fees In XBTC",
  SpotFeesToDeployer: "Spot Trading Fees To XORA Deployer",
};

async function fetch(options: FetchOptions) {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();

  for (const [token, cgId] of Object.entries(XBTC_TOKENS)) {
    const fees = await queryHyperliquidSpotDeployerFeesV2(options, token);
    dailyFees.addCGToken(cgId, fees, METRICS.SpotFees);
    dailyRevenue.addCGToken(cgId, fees, METRICS.SpotFeesToDeployer);
  }

  return { dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue.clone() };
}

const methodology = {
  Fees: "Hyperliquid spot trading fees paid in XBTC (@1195, HIP-1 #1340), excluding builder-code fees and off-Hyperliquid BTC bridge fees.",
  Revenue: "All Hyperliquid spot trading fees paid in XBTC, kept by the XORA HIP-1 deployer (deployerTradingFeeShare = 1.0).",
  ProtocolRevenue: "All Hyperliquid spot trading fees paid in XBTC, kept by the XORA HIP-1 deployer.",
};

const breakdownMethodology = {
  Fees: {
    [METRICS.SpotFees]: "Trading fees paid in XBTC on its Hyperliquid spot pair (@1195), excluding builder-code fees.",
  },
  Revenue: {
    [METRICS.SpotFeesToDeployer]: "Trading fees paid in XBTC kept in full by the XORA HIP-1 deployer.",
  },
  ProtocolRevenue: {
    [METRICS.SpotFeesToDeployer]: "Trading fees paid in XBTC kept in full by the XORA HIP-1 deployer.",
  },
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.HYPERLIQUID],
  start: "2026-11-25",
  methodology,
  breakdownMethodology,
};

export default adapter;
