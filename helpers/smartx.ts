import { FetchOptions } from "../adapters/types";
import { queryAllium } from "./allium";
import { timeFilter } from "./alliumSolanaEvents";
import { CHAIN } from "./chains";
import ADDRESSES from "./coreAssets.json";
import { getRelayRequestsPayingAppFee, RELAY_CHAINS } from "./relay";

// SmartX (https://smartx.io) keeps user balances in USDC on Solana. Solana swaps pay the fee in USDC inside the swap
// transaction; trades on other chains go through Relay, which credits SmartX's app fee off-chain.
// Swap with its fee: https://solscan.io/tx/4FeKqterZhhN19iqwDfg4KdMzuzovQWRwAQ8fVuP92MVpSoYYsRVE68sWvnPM2Qv5ajt5DoZRXYLPMJi9NWfBQeP
const FEE_WALLET = "oKS5uMcFcj6bNNhaMfDDe1pRK9NsFqF8odRiGpwiJtL";
// pay the network fee of every SmartX swap on Solana: the first one until 2026-12-12, the second since 2026-11-27
const GAS_SPONSORS = ["HCtoN4tNSMN4kiWRUsHNNtvmYEeix4GQTmzUc4t5Vi4w", "3qVcRdwc19DHthaj1VodQ6fYXwX2ojuGftujnUiy7Ckg"];
// app fee recipient on Relay; the Solana transactions of its traders are paid by GAS_SPONSORS
const RELAY_FEE_WALLET = "0xc7dc076ab1a6b025d364169f9444398e7be13af7";
// pays referrers their commissions on all chains, e.g. https://solscan.io/tx/qiRkQzyprKKFKYzDHTc8PCucJQwb1J3wLHoyrmDdKfmtMAyZLhZd31nCbCeFUzPKkkAAC6TSFVoq2Rv9nfJjBm3
const REFERRAL_WALLET = "AUehZByfdb8u5qMawMycNsEa8LQe3phXgALPPg423zYS";
const SOLANA_RELAY_ID = 792703809;
const USDC = ADDRESSES.solana.USDC;

// a trader with at least this many swaps a day whose buys and sells differ by no more than this share takes no real position
const ROUND_TRIP_MIN_SWAPS = 4;
const ROUND_TRIP_MAX_NET = 0.02;

export const smartxChains: Record<string, { start: string }> = {
  [CHAIN.SOLANA]: { start: "2026-11-04" }, // first fee paid to FEE_WALLET
  [CHAIN.BSC]: { start: "2026-10-23" },
  [CHAIN.ROBINHOOD]: { start: "2026-10-25" },
  [CHAIN.BASE]: { start: "2026-10-26" },
  [CHAIN.ETHEREUM]: { start: "2026-10-30" },
  [CHAIN.ELYSIUM]: { start: "2026-11-20" },
};

const solanaSwapsSql = (options: FetchOptions) => `
  WITH fees AS (
    SELECT txn_id, from_address AS trader, SUM(raw_amount) AS fee
    FROM solana.assets.transfers
    WHERE ${timeFilter(options)} AND mint = '${USDC}' AND to_address = '${FEE_WALLET}' AND signer IN (${GAS_SPONSORS.map((sponsor) => `'${sponsor}'`).join(", ")})
    GROUP BY 1, 2
  ),
  swaps AS (
    SELECT f.txn_id, f.trader, f.fee,
      SUM(IFF(t.from_address = f.trader, t.raw_amount, 0)) AS paid,
      SUM(IFF(t.to_address = f.trader, t.raw_amount, 0)) AS received
    FROM fees f
    JOIN solana.assets.transfers t ON t.txn_id = f.txn_id
    WHERE ${timeFilter(options, "t.")} AND t.mint = '${USDC}'
    GROUP BY 1, 2, 3
  ),
  traders AS (
    SELECT trader, COUNT(*) AS swaps, SUM(fee) AS fees,
      SUM(IFF(paid > received, paid, 0)) AS bought,
      SUM(IFF(paid > received, 0, received)) AS sold
    FROM swaps
    GROUP BY 1
  )
  SELECT
    COALESCE(SUM(fees), 0) AS fees,
    COALESCE(SUM(IFF(swaps >= ${ROUND_TRIP_MIN_SWAPS} AND ABS(bought - sold) <= ${ROUND_TRIP_MAX_NET} * (bought + sold), 0, bought + sold)), 0) AS volume,
    COALESCE((
      SELECT SUM(raw_amount) FROM solana.assets.transfers
      WHERE ${timeFilter(options)} AND mint = '${USDC}' AND from_address = '${REFERRAL_WALLET}'
    ), 0) AS referrals,
    EXISTS (
      SELECT 1 FROM solana.assets.transfers
      WHERE block_timestamp >= TO_TIMESTAMP_NTZ(${options.endTimestamp}) AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp + 900})
    ) AS indexed
  FROM traders
`;

export const prefetchSmartx = async (options: FetchOptions): Promise<any> => {
  const [solana] = await queryAllium(solanaSwapsSql(options));
  if (!solana?.indexed) throw new Error(`smartx: Allium has not indexed Solana past ${new Date(options.endTimestamp * 1e3).toISOString()} yet`);

  // Relay trades are USDC on Solana to or from a token on another chain, and are booked on that chain
  // (on Solana for a chain not listed above)
  const relay: Record<string, Record<string, number>> = {};
  for (const { fromChainId, toChainId, inUsd, outUsd, feeUsd } of await getRelayRequestsPayingAppFee(options, RELAY_FEE_WALLET)) {
    const isBuy = fromChainId === SOLANA_RELAY_ID;
    const tokenChain = RELAY_CHAINS[(isBuy ? toChainId : fromChainId) as number];
    const totals = relay[smartxChains[tokenChain] ? tokenChain : CHAIN.SOLANA] ??= { volume: 0, fees: 0 };
    totals.volume += isBuy ? inUsd : outUsd;
    totals.fees += feeUsd;
  }
  return { solana, relay };
};

export const getSmartxBalances = (options: FetchOptions, metric: "volume" | "fees" | "referrals", label?: string) => {
  const { solana, relay } = options.preFetchedResults;
  const balances = options.createBalances();
  if (options.chain === CHAIN.SOLANA) balances.add(USDC, solana[metric], label);
  balances.addUSDValue(relay[options.chain]?.[metric] ?? 0, label);
  return balances;
};
