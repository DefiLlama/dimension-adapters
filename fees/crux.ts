import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";
import { addTokensReceived, getSolanaReceived } from "../helpers/token";
import { METRIC } from "../helpers/metrics";

/**
 * Crux (https://cruxprotocol.xyz): a trading terminal and launchpad. One account trades coins on Solana, Base,
 * BNB Chain, Robinhood Chain and Elysium from a single cash balance.
 *
 * Crux charges 0.5% of each trade (0.15% on major tokens), at least $0.05, never above 5%, always in the cash
 * token (USDC, or USDT on BNB Chain, USDG on Robinhood Chain), inside the trade's own transaction:
 *  - EVM chains: KyberSwap's fee receiver in each swap, and a direct transfer on Crux's own pools, both paid to the
 *    Crux fee wallet 0x9DA02AcEace7d782496a0AA31b68a7170AA5312C (the same address on every EVM chain).
 *  - Solana: a USDC transfer to the Crux fee wallet in the same transaction as the Jupiter swap.
 * All fees are kept by Crux: there are no referral, cashback or holder payouts.
 */

const EVM_FEE_WALLET = "0x9DA02AcEace7d782496a0AA31b68a7170AA5312C";
// Solana: fees go to the fee wallet, or to the wallet that pays Crux users' network fees while that one runs low.
const SOLANA_FEE_WALLETS = [
  "54drirH8v2r6WQqXesLTWfcBS9GbN3c2ckVDaKBo4jFC", // fee wallet
  "F2ZSVEaHRHpyB5qSeQVGufRDYPx2hF7yAX4LwwsGY8D9", // network-fee wallet
];

// The cash token each chain's fees are paid in, and the first day Crux trading ran there.
const chainConfig: Record<string, { start: string; cash?: string }> = {
  [CHAIN.SOLANA]: { start: "2026-11-20" },
  [CHAIN.BASE]: { start: "2026-11-19", cash: ADDRESSES.base.USDC },
  [CHAIN.BSC]: { start: "2026-11-17", cash: ADDRESSES.bsc.USDT },
  [CHAIN.ROBINHOOD]: { start: "2026-12-02", cash: "0x5fc5360d0400a0fd4f2af552add042d716f1d168" }, // USDG
  [CHAIN.ELYSIUM]: { start: "2026-12-16", cash: "0xb47c4c8f73f009cc0c0d3f92b388d13e293f0b65" }, // USDC
};

async function fetch(options: FetchOptions) {
  const dailyFees = options.createBalances();
  if (options.chain === CHAIN.SOLANA) {
    await getSolanaReceived({ options, balances: dailyFees, targets: SOLANA_FEE_WALLETS, mints: [ADDRESSES.solana.USDC] });
  } else {
    // Only the cash token: the fee wallet also holds gas coins, which are not fees.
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
