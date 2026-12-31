// Moverse — fees adapter.
//
// Moverse (https://moverse.pro) is a non-custodial Chrome extension for liquidity providers on
// Meteora DLMM and DLMM Pro (Solana). Users keep their keys in their own browser; Moverse builds
// the transactions that open, add to, rebalance, claim, close and zap (close and swap back to SOL)
// their positions, and also offers in-wallet swaps and transfers.
//
// Every Moverse fee is one native SOL transfer to a single fee wallet, inside the user's own
// transaction:
//
//   BkKQ6hS4nHF1FXbmkTuVB8kK8MKSGgxYtvptWmqGMVRS
//   https://solscan.io/account/BkKQ6hS4nHF1FXbmkTuVB8kK8MKSGgxYtvptWmqGMVRS
//
// Current rates: 5% of the LP fees a position claims (at claim, close or zap, never on principal),
// 0.03% of the SOL value deposited on entry (capped at 0.02 SOL), 0.1% of an in-wallet swap and
// 0.05% of a transfer to an outside wallet (capped at 0.005 SOL). The fees of one transaction are
// paid as a single transfer, so they cannot be told apart on chain and are reported under one label.
//
// Only SOL received by that wallet is counted, so airdropped tokens never add to the figures, and
// transfers in transactions where the fee wallet itself also sends are skipped, so moving its own
// funds is not counted as a fee. LP trading fees themselves stay with the user and are already
// counted by Meteora.
//
// Part of every fee is returned later from a separate rewards wallet (https://moverse.pro/docs/fees):
// cashback of 0% to 25% set by the payer's 30-day volume rank and invite, then referral shares of
// 25% / 5% / 2% for up to three inviter levels, taken from what remains after cashback. Both depend
// on the payer's rank and invite chain, which are not on chain, so the retained share cannot be
// derived per receipt. Only gross fees are reported here; revenue is left out rather than overstated.
import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";
import { getSolanaReceived } from "../helpers/token";
import ADDRESSES from "../helpers/coreAssets.json";

const FEE_WALLET = "BkKQ6hS4nHF1FXbmkTuVB8kK8MKSGgxYtvptWmqGMVRS";

const fetch = async (options: FetchOptions) => {
  const received = await getSolanaReceived({
    options,
    target: FEE_WALLET,
    mints: [ADDRESSES.solana.SOL],
    blacklist_tx_senders: [FEE_WALLET],
  });

  const dailyFees = options.createBalances();
  dailyFees.addBalances(received, METRIC.SERVICE_FEES);

  return {
    dailyFees,
    dailyUserFees: dailyFees,
  };
};

const methodology = {
  Fees: "Fees users pay for using Moverse: 5% of the LP fees a position claims, 0.03% of the SOL deposited on entry (capped at 0.02 SOL), 0.1% of in-wallet swaps and 0.05% of transfers to outside wallets (capped at 0.005 SOL), paid in SOL to the Moverse fee wallet.",
  UserFees: "All Moverse fees are paid directly by the user, inside the user's own transaction.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.SERVICE_FEES]: "SOL received by the Moverse fee wallet: the performance fee on claimed LP fees, the entry fee, the swap fee and the transfer fee, paid together as one transfer per transaction.",
  },
  UserFees: {
    [METRIC.SERVICE_FEES]: "Moverse fees paid by users in their own transactions.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.SOLANA],
  start: "2026-12-07",
  dependencies: [Dependencies.ALLIUM],
  isExpensiveAdapter: true,
  methodology,
  breakdownMethodology,
  // Revenue is not reported: cashback (0-25%, by the payer's volume rank and invite) and referral shares
  // (25% / 5% / 2% over three inviter levels) are paid out of these fees per user, and neither the rank nor
  // the invite chain is on chain, so the retained share cannot be derived.
  skipBreakdownValidation: true,
};

export default adapter;
