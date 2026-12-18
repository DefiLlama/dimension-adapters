import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";
import { addTokensReceived, getSolanaReceived } from "../helpers/token";
import { METRIC } from "../helpers/metrics";

// Same wallet on every EVM chain, sample fee tx on Base: 0xc778e77155197d9e1d2cc9ceb0fe95cebf7e2d02a9f54c10df1d3b624aa14dfc
const EVM_FEE_WALLET = "0x9DA02AcEace7d782496a0AA31b68a7170AA5312C";
// Solana fees land in the wallet that pays users' network fees, sample fee tx: 3dHTKz6rBmrNA24Drq78d67Sh5MfrEnphdYKnmu5Vi9657NuqLDhUGhHpzVWStLeQSer58o3oyNsCnVZ61oVFuaC
const SOLANA_FEE_WALLET = "F2ZSVEaHRHpyB5qSeQVGufRDYPx2hF7yAX4LwwsGY8D9";
// Crux's Solana cash wallet: receives top-ups and sweeps from the fee wallet, no trade fees
const SOLANA_CASH_WALLET = "54drirH8v2r6WQqXesLTWfcBS9GbN3c2ckVDaKBo4jFC";

const chainConfig: Record<string, { start: string; cash?: string }> = {
  [CHAIN.SOLANA]: { start: "2026-11-16" },
  [CHAIN.BASE]: { start: "2026-11-19", cash: ADDRESSES.base.USDC },
  [CHAIN.BSC]: { start: "2026-11-17", cash: ADDRESSES.bsc.USDT },
  [CHAIN.ROBINHOOD]: { start: "2026-12-02", cash: "0x5fc5360d0400a0fd4f2af552add042d716f1d168" }, // USDG
  [CHAIN.ELYSIUM]: { start: "2026-12-16", cash: ADDRESSES.elysium.USDC },
};

async function fetch(options: FetchOptions) {
  const dailyFees = options.createBalances();
  if (options.chain === CHAIN.SOLANA) {
    await getSolanaReceived({ options, balances: dailyFees, target: SOLANA_FEE_WALLET, mints: [ADDRESSES.solana.USDC], blacklists: [SOLANA_CASH_WALLET] });
  } else {
    // cash token only: the wallet also receives gas top-ups
    await addTokensReceived({ options, balances: dailyFees, target: EVM_FEE_WALLET, tokens: [chainConfig[options.chain].cash!] });
  }
  const fees = dailyFees.clone(1, METRIC.TRADING_FEES);
  return { dailyFees: fees, dailyRevenue: fees.clone(), dailyProtocolRevenue: fees.clone() };
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  adapter: Object.fromEntries(Object.entries(chainConfig).map(([chain, cfg]) => [chain, { fetch, start: cfg.start }])),
  dependencies: [Dependencies.ALLIUM],
  methodology: {
    Fees: "Trading fees paid by Crux users: 0.5% of each trade (0.15% on major tokens), at least $0.05, paid in the chain's cash token to the Crux fee wallet inside the trade's own transaction.",
    Revenue: "All trading fees are kept by Crux.",
    ProtocolRevenue: "All trading fees go to Crux.",
  },
  breakdownMethodology: {
    Fees: { [METRIC.TRADING_FEES]: "Fees on trades placed through the Crux terminal, Crux Desk and copy trading." },
    Revenue: { [METRIC.TRADING_FEES]: "All trading fees are kept by Crux." },
    ProtocolRevenue: { [METRIC.TRADING_FEES]: "All trading fees go to Crux." },
  },
};

export default adapter;
