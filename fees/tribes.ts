import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";
import fetchURL from "../utils/fetchURL";

// Completed trades from Tribes' own API. Relay credits its app fee to Tribes off-chain, so logs cannot cover it.
// Relay app fee recipient: 0xDA97394473633F4641ef9815061bc15adE8419A0
// Stock trade fee wallet (USDC on Solana): E3zNAF2CmmHcinwtou4Et8Q7Ez6K9KWu5ShaacgDxnZQ
// $TRIBES on Robinhood Chain, burned to 0x...dEaD: 0x56fcb5cC32D8ddA466dCC5FE4300576E67fcf20E
const API = "https://zrwjkcdvmjlvkovciems.supabase.co/functions/v1/defillama";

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

const LABELS = {
  TO_TREASURY: "Trading Fees To Treasury",
  TO_BUYBACK_RESERVE: "Trading Fees To Buyback Reserve",
  TO_REFERRERS: "Trading Fees To Referrers",
  CASHBACK: "Trading Fees Cashback To Traders",
  REWARDS: "Trading Fees To Reward Programs",
  BURN: METRIC.TOKEN_BUY_BACK,
};

type Trade = {
  chain: string;
  appFeeUsd: number;
  burnUsd: number;
  buybackUsd: number;
  cashbackUsd: number;
  referralUsd: number;
  rewardsUsd: number;
};

const prefetch = async (options: FetchOptions): Promise<any> => {
  const { trades } = await fetchURL(`${API}?start=${options.startTimestamp}&end=${options.endTimestamp}`);
  if (!Array.isArray(trades)) throw new Error("tribes: unexpected API response");

  const listedChains = Object.values(chainConfig).map(({ apiChain }) => apiChain);
  const unlisted = trades.find((trade: Trade) => !listedChains.includes(trade.chain));
  if (unlisted) throw new Error(`tribes: unlisted chain ${unlisted.chain}`);

  return trades;
};

const fetch = async (options: FetchOptions) => {
  const { apiChain } = chainConfig[options.chain];
  const trades: Trade[] = options.preFetchedResults.filter((trade: Trade) => trade.chain === apiChain);

  const dailyFees = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();

  for (const trade of trades) {
    const paidOut = trade.referralUsd + trade.cashbackUsd + trade.rewardsUsd;

    dailyFees.addUSDValue(trade.appFeeUsd + trade.burnUsd, METRIC.TRADING_FEES);

    dailySupplySideRevenue.addUSDValue(trade.referralUsd, LABELS.TO_REFERRERS);
    dailySupplySideRevenue.addUSDValue(trade.cashbackUsd, LABELS.CASHBACK);
    dailySupplySideRevenue.addUSDValue(trade.rewardsUsd, LABELS.REWARDS);

    dailyProtocolRevenue.addUSDValue(trade.appFeeUsd - trade.buybackUsd - paidOut, LABELS.TO_TREASURY);
    // set aside for $TRIBES buybacks but not spent yet, so it is not holders revenue
    dailyProtocolRevenue.addUSDValue(trade.buybackUsd, LABELS.TO_BUYBACK_RESERVE);

    dailyHoldersRevenue.addUSDValue(trade.burnUsd, LABELS.BURN);
  }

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
    [METRIC.TRADING_FEES]: "Fees on each completed trade: 0.5% on crypto (on builds with the per-trade burn, 0.25% app fee plus 0.25% that buys and burns $TRIBES, counted once the burn is confirmed on-chain) and 0.2% on tokenized stocks.",
  },
  UserFees: {
    [METRIC.TRADING_FEES]: "App fee and buy-and-burn fee paid by the trader on each completed trade.",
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
