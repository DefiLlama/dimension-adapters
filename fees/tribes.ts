import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";
import fetchURL from "../utils/fetchURL";

/**
 * Tribes, a social trading app (iOS, Android, web and Telegram mini app): https://tribes.wtf
 *
 * Every buy, sell or token-to-token swap in the app pays a fee on the traded value:
 *  - Crypto trades go through Relay with Tribes' app fee, paid to Tribes' Relay app balance:
 *      0.5% of the trade (half commission, half set aside for a $TRIBES buyback) on app builds without the
 *      per-trade burn, and every trade while the burn is switched off ("manual" regime);
 *      0.25% (all commission) on builds with the burn ("burn" regime, first trade 2026-10-26), where the trader
 *      also pays a separate 0.25% that buys $TRIBES on Robinhood Chain and sends it to the dead address.
 *  - Tokenized stocks (Solana, from 2026-11-27) go through Jupiter with a 0.2% fee, all commission ("stock" regime).
 * Out of the commission Tribes pays cashback to the trader, a share to their referrer, and activity, call
 * author, Tribe owner, thesis and shared-trade rewards, paid out in USDC on Solana.
 *
 * The API serves, for any [start, end) window of at most a day, the completed trades themselves (no account
 * named): settlement time, chain of the token traded, fee regime, on-chain transaction hash, the app fee Relay
 * (or Jupiter) collected, the burn once it is confirmed on-chain with its transaction hash, the buyback
 * set-aside, and the rewards booked on the trade. Not served: withdrawals and deposits (a person moving their
 * own money, never charged a trading fee), quotes never signed, failed or refunded trades, and the team's own
 * test accounts. Each trade appears once, on the chain of the token it bought or sold, so a cross-chain trade
 * (e.g. Solana USDC into a token on BNB Chain) is not counted on both chains.
 *
 * On-chain anchors, to check any window independently:
 *  - Relay app fee recipient: 0xDA97394473633F4641ef9815061bc15adE8419A0 (every Relay trade's appFees.recipient)
 *  - $TRIBES (Robinhood Chain): 0x56fcb5cC32D8ddA466dCC5FE4300576E67fcf20E, burned to 0x000000000000000000000000000000000000dEaD
 *    e.g. trade 3N2mn1xTb4T5UQzcv5cr1mLPEsGXDb6ZztTczfph1swL5x8S9t7vu3iHe9eBxRyeSrBe5YdL3yUShxvG3gTrimLE (Solana, $5 buy,
 *    $0.0125 app fee) and its burn 0xac50033b72d29a17378825145ac1fb49ee775d04b505a60a33af1d4417412700 (Robinhood Chain, $0.0125)
 *  - Stock trades pay the 0.2% fee as a USDC transfer inside the trade's own Solana transaction to the fee wallet
 *    E3zNAF2CmmHcinwtou4Et8Q7Ez6K9KWu5ShaacgDxnZQ, e.g. 78Ui1B4mZXThVWhWnj2Vcepg5W1Sk6mfpFWw4s6W5Dg9beorf2PhHZxuXa6rW337tatgDx6WZU6t3N6KDYvNCsq ($2 buy, $0.004 fee)
 *
 * Perps (Hyperliquid builder code) are not counted here.
 */
const API = "https://zrwjkcdvmjlvkovciems.supabase.co/functions/v1/defillama";

// first completed trade on each chain, and the chain's name in the Tribes API
const chainConfig: Record<string, { start: string; apiChain: string }> = {
  [CHAIN.ETHEREUM]: { start: "2026-09-22", apiChain: "ethereum" },
  [CHAIN.BSC]: { start: "2026-09-24", apiChain: "bnb" },
  [CHAIN.SOLANA]: { start: "2026-09-28", apiChain: "solana" },
  [CHAIN.ARBITRUM]: { start: "2026-09-29", apiChain: "arbitrum" },
  [CHAIN.BASE]: { start: "2026-09-29", apiChain: "base" },
  [CHAIN.MONAD]: { start: "2026-09-29", apiChain: "monad" },
  [CHAIN.OPTIMISM]: { start: "2026-09-29", apiChain: "optimism" },
  [CHAIN.POLYGON]: { start: "2026-09-29", apiChain: "polygon" },
  [CHAIN.ROBINHOOD]: { start: "2026-10-06", apiChain: "robinhood" },
};

// Tribes API chain name -> DefiLlama chain; a name missing here throws rather than dropping the trade
const chainOfApi: Record<string, string> = Object.fromEntries(
  Object.entries(chainConfig).map(([chain, { apiChain }]) => [apiChain, chain]),
);

const LABELS = {
  BURN_FEES: "Buy And Burn Fees",
  TO_TREASURY: "Trading Fees To Treasury",
  TO_BUYBACK_RESERVE: "Trading Fees To Buyback Reserve",
  TO_REFERRERS: "Trading Fees To Referrers",
  CASHBACK: "Trading Fees Cashback To Traders",
  REWARDS: "Trading Fees To Reward Programs",
  BURN: METRIC.TOKEN_BUY_BACK,
};

type Trade = {
  chain: string;
  txHash: string;
  appFeeUsd: number;
  burnUsd: number;
  buybackUsd: number;
  cashbackUsd: number;
  referralUsd: number;
  rewardsUsd: number;
};

type ChainTotals = Omit<Trade, "chain" | "txHash">;

// one call per window covers every chain
const prefetch = async (options: FetchOptions): Promise<any> => {
  const res: { trades?: Trade[] } = await fetchURL(`${API}?start=${options.startTimestamp}&end=${options.endTimestamp}`);
  if (!Array.isArray(res?.trades)) throw new Error("tribes: unexpected API response");

  const byChain: Record<string, ChainTotals> = {};
  const seen = new Set<string>();
  for (const trade of res.trades) {
    // every trade carries its own transaction; a repeated one is dropped
    if (trade.txHash) {
      if (seen.has(trade.txHash)) continue;
      seen.add(trade.txHash);
    }
    const chain = chainOfApi[trade.chain];
    if (!chain) throw new Error(`tribes: unknown chain ${trade.chain}`);
    const totals = (byChain[chain] ??= { appFeeUsd: 0, burnUsd: 0, buybackUsd: 0, cashbackUsd: 0, referralUsd: 0, rewardsUsd: 0 });
    for (const key of Object.keys(totals) as (keyof ChainTotals)[]) {
      const value = Number(trade[key]);
      if (!Number.isFinite(value)) throw new Error(`tribes: bad ${key} on ${trade.txHash}`);
      totals[key] += value;
    }
  }
  return byChain;
};

const fetch = async (options: FetchOptions) => {
  const t: ChainTotals = options.preFetchedResults[options.chain] ?? { appFeeUsd: 0, burnUsd: 0, buybackUsd: 0, cashbackUsd: 0, referralUsd: 0, rewardsUsd: 0 };

  const dailyFees = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();

  dailyFees.addUSDValue(t.appFeeUsd, METRIC.TRADING_FEES);
  dailyFees.addUSDValue(t.burnUsd, LABELS.BURN_FEES);

  dailySupplySideRevenue.addUSDValue(t.referralUsd, LABELS.TO_REFERRERS);
  dailySupplySideRevenue.addUSDValue(t.cashbackUsd, LABELS.CASHBACK);
  dailySupplySideRevenue.addUSDValue(t.rewardsUsd, LABELS.REWARDS);

  // rewards are a share of each trade's commission, so the treasury's part is never negative
  dailyProtocolRevenue.addUSDValue(t.appFeeUsd - t.buybackUsd - t.referralUsd - t.cashbackUsd - t.rewardsUsd, LABELS.TO_TREASURY);
  // "manual" regime buyback half: earmarked for buying $TRIBES back but not yet executed, so it stays with Tribes
  dailyProtocolRevenue.addUSDValue(t.buybackUsd, LABELS.TO_BUYBACK_RESERVE);

  dailyHoldersRevenue.addUSDValue(t.burnUsd, LABELS.BURN);

  const dailyRevenue = dailyProtocolRevenue.clone();
  dailyRevenue.addBalances(dailyHoldersRevenue);

  return {
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailySupplySideRevenue,
    dailyRevenue,
    dailyProtocolRevenue,
    dailyHoldersRevenue,
  };
};

const methodology = {
  Fees: "Trading fees paid by Tribes users on completed buys, sells and swaps: the app fee collected through Relay (0.5%, or 0.25% on builds with the per-trade burn) or Jupiter (0.2% on tokenized stocks), plus the 0.25% the trader pays to buy and burn $TRIBES. Excludes deposits, withdrawals, failed or refunded trades and the team's test accounts.",
  UserFees: "Every fee is paid by the trader on their own trade.",
  SupplySideRevenue: "Cashback to traders, referral rewards to referrers, and activity, call author, Tribe owner, thesis, shared-trade and first-scan rewards, all paid out of the trading fee commission.",
  Revenue: "Trading fees minus the cashback, referral and reward payouts, including the fees used to buy and burn $TRIBES.",
  ProtocolRevenue: "Trading fee commission kept by Tribes after cashback, referral and reward payouts, plus the buyback share of 0.5% trades that is set aside but not yet spent on $TRIBES.",
  HoldersRevenue: "$TRIBES bought on the market with 0.25% of each trade and sent to the dead address, counted once the burn is confirmed on-chain.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.TRADING_FEES]: "App fee on each completed trade, collected through Relay (0.5%, or 0.25% on builds with the per-trade burn) or Jupiter (0.2% on tokenized stocks).",
    [LABELS.BURN_FEES]: "0.25% of each trade paid by the trader to buy $TRIBES and burn it, on builds with the per-trade burn, counted once the burn is confirmed on-chain.",
  },
  UserFees: {
    [METRIC.TRADING_FEES]: "App fee paid by the trader on each completed trade.",
    [LABELS.BURN_FEES]: "Buy-and-burn fee paid by the trader on each completed trade.",
  },
  SupplySideRevenue: {
    [LABELS.TO_REFERRERS]: "Share of the commission paid to the trader's referrer.",
    [LABELS.CASHBACK]: "Share of the commission paid back to the trader as cashback.",
    [LABELS.REWARDS]: "Activity, call author, Tribe owner, thesis, shared-trade and first-scan rewards paid out of the commission.",
  },
  Revenue: {
    [LABELS.TO_TREASURY]: "Commission kept by Tribes after cashback, referral and reward payouts.",
    [LABELS.TO_BUYBACK_RESERVE]: "Buyback half of 0.5% trades, set aside for buying $TRIBES back and not yet spent.",
    [LABELS.BURN]: "$TRIBES bought with the buy-and-burn fee and sent to the dead address.",
  },
  ProtocolRevenue: {
    [LABELS.TO_TREASURY]: "Commission kept by Tribes after cashback, referral and reward payouts.",
    [LABELS.TO_BUYBACK_RESERVE]: "Buyback half of 0.5% trades, set aside for buying $TRIBES back and not yet spent.",
  },
  HoldersRevenue: {
    [LABELS.BURN]: "$TRIBES bought with the buy-and-burn fee and sent to the dead address.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  prefetch,
  adapter: chainConfig,
  methodology,
  breakdownMethodology,
};

export default adapter;
