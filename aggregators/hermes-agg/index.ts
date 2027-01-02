import ADDRESSES from "../../helpers/coreAssets.json";
import { CHAIN } from "../../helpers/chains";
import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { queryDuneSql } from "../../helpers/dune";

// Read-only account Hermes adds to the Jito tip of every swap it builds: https://www.hermesagg.xyz/docs/privacy#public
const HERMES_SWAP_MARK = "jitodontfront1111111111Hermes11111111111111";
// Hermes's own mark, on a swap that goes without a Jito tip (too large for it, or the wallet short of SOL; the mark rides
// on its own instruction or on one the transaction already has). Counted only with a router Hermes swaps through in the
// same transaction, so a deposit straight into a protocol is not counted as swap volume.
const HERMES_MARK = "HermesAgg11111111111111111111111111111111111";
const ROUTERS = [
  "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4", // Jupiter
  "DF1ow4tspfHX9JwWJsAb9epbkA8hmpSEAtxXy1V27QBH", // DFlow
];
// Jito's tip accounts (getTipAccounts on Jito's block engine); the tip is a cost, not volume
const JITO_TIP_ACCOUNTS = [
  "96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5",
  "HFqU5x63VTqvQss8hp11i4wVV8bD44PvwucfZ2bU7gRe",
  "Cw8CFyM9FkoMi7K7Crf6HNQqf4uEMzpKw6QNghXLvLkY",
  "ADaUMid9yfUytqMBgopwjb2DTLSokTSzL1zt6iGPaS49",
  "DfXygSm4jCyNCybVYYK6DwvWqjKee8pbDmJGcLWNDXjh",
  "ADuUkR4vqLUMWXxW9gh6D6L8pMSawimctcNZ5pGwDcEt",
  "DttWaMuVvTiduZRnguLF7jNxTgiMBZ1hyAumKUiL2KRL",
  "3AVi9Tg9Uo68tJfuvoKvqKNWKkC5wPdSSdeBnizKZ6jT",
];
const DUNE_INDEXING_DELAY = 10 * 60 * 60;
// Dune holds a day only once its Solana transactions reach this close to the window end
const DUNE_COVERAGE_SLACK = 10 * 60;

const fetch = async (options: FetchOptions) => {
  if (options.endTimestamp > Date.now() / 1e3 - DUNE_INDEXING_DELAY)
    throw new Error("hermes-agg: day ended less than 10 hours ago, waiting for Dune Solana indexing");

  const rows = await queryDuneSql(options, `
    WITH txs AS (
      SELECT id AS tx_id, fee
      FROM solana.transactions
      WHERE TIME_RANGE
        AND success
        AND (contains(account_keys, '${HERMES_SWAP_MARK}') OR (contains(account_keys, '${HERMES_MARK}') AND cardinality(filter(account_keys, (k) -> k IN (${ROUTERS.map((r) => `'${r}'`).join(", ")}))) > 0))
    ),
    activity AS (
      SELECT
        a.tx_id, a.block_time, a.address, a.token_mint_address, a.token_balance_owner, a.balance_change, a.token_balance_change, t.fee,
        max(CASE WHEN a.signed AND a.token_mint_address IS NULL THEN a.address END) OVER (PARTITION BY a.tx_id) AS wallet,
        sum(CASE WHEN a.token_mint_address IS NULL AND a.address IN (${JITO_TIP_ACCOUNTS.map((a) => `'${a}'`).join(", ")}) THEN a.balance_change ELSE 0 END)
          OVER (PARTITION BY a.tx_id) AS tip
      FROM solana.account_activity a
      JOIN txs t ON t.tx_id = a.tx_id
      WHERE TIME_RANGE
        AND a.tx_success
    ),
    moves AS (
      SELECT
        tx_id,
        date_trunc('hour', block_time) AS hour,
        from_base58(COALESCE(token_mint_address, '${ADDRESSES.solana.SOL}')) AS mint,
        SUM(
          CASE
            WHEN token_mint_address IS NULL AND address = wallet THEN CAST(balance_change + fee + tip AS DOUBLE) / 1e9
            WHEN token_mint_address IS NOT NULL AND token_balance_owner = wallet THEN CAST(token_balance_change AS DOUBLE)
            ELSE 0
          END
        ) AS amount
      FROM activity
      GROUP BY 1, 2, 3
    ),
    -- prices.hour has no block_time column, so the day's block-time filter can't cover it: its own price bounds keep it to the day
    day_prices AS (
      SELECT contract_address, timestamp, price
      FROM prices.hour
      WHERE blockchain = 'solana'
        AND timestamp >= from_unixtime(${options.startTimestamp})
        AND timestamp < from_unixtime(${options.endTimestamp})
    ),
    priced AS (
      SELECT m.tx_id, m.hour, m.mint, m.amount, p.price
      FROM moves m
      LEFT JOIN day_prices p ON p.contract_address = m.mint AND p.timestamp = m.hour
      WHERE m.amount <> 0
    ),
    first_priced AS (
      SELECT contract_address, min(timestamp) AS first_hour
      FROM day_prices
      GROUP BY 1
    ),
    -- prices.hour is filled forward from a token's first priced hour, so a missing hour after that means Dune is behind.
    -- Before that hour the token simply had no price yet: it counts as $0 like an unpriced token.
    lagged AS (
      SELECT count(*) AS n
      FROM priced q
      JOIN first_priced f ON f.contract_address = q.mint
      WHERE q.price IS NULL
        AND q.hour >= f.first_hour
    ),
    -- A token Dune never prices counts as $0; GREATEST below then takes the swap's priced side
    per_tx AS (
      SELECT
        tx_id,
        SUM(CASE WHEN amount < 0 THEN -amount * COALESCE(price, 0) ELSE 0 END) AS out_usd,
        SUM(CASE WHEN amount > 0 THEN amount * COALESCE(price, 0) ELSE 0 END) AS in_usd
      FROM priced
      GROUP BY tx_id
    )
    SELECT
      (SELECT SUM(GREATEST(out_usd, in_usd)) FROM per_tx) AS volume,
      (SELECT count(*) FROM per_tx WHERE GREATEST(out_usd, in_usd) = 0) AS unpriced_txs,
      (SELECT n FROM lagged) AS lagged_moves,
      (SELECT count(*) FROM txs t WHERE NOT EXISTS (SELECT 1 FROM activity a WHERE a.tx_id = t.tx_id)) AS missing_activity,
      (SELECT to_unixtime(max(block_time)) FROM solana.transactions WHERE TIME_RANGE) AS last_block,
      (SELECT to_unixtime(max(timestamp)) FROM day_prices WHERE contract_address = from_base58('${ADDRESSES.solana.SOL}')) AS last_price_hour
  `);

  const row = rows?.[0];
  if (!row) throw new Error(`hermes-agg: no Dune result for ${options.dateString}`);

  // Dune must hold Solana transactions up to the window's last 10 minutes, so an indexing gap throws instead of storing $0.
  // A NULL volume on a fully indexed day is a real zero: no Hermes swaps that day.
  if (row.last_block == null || Number(row.last_block) < options.endTimestamp - DUNE_COVERAGE_SLACK)
    throw new Error(`hermes-agg: Dune has not indexed Solana up to ${new Date(options.endTimestamp * 1e3).toISOString()} yet`);
  // Volume comes from solana.account_activity: every successful transaction pays a fee, so each marked one must have rows there
  if (Number(row.missing_activity) > 0)
    throw new Error(`hermes-agg: ${row.missing_activity} Hermes swaps on ${options.dateString} have no account activity in Dune yet`);

  // Dune must have priced the window's last hour, and every token it prices must have a price at each hour it moved from its first priced hour on,
  // so price lag throws instead of storing an undercount
  if (row.last_price_hour == null || Number(row.last_price_hour) < options.endTimestamp - 3600)
    throw new Error(`hermes-agg: Dune has no hourly prices up to ${new Date(options.endTimestamp * 1e3).toISOString()} yet`);
  if (Number(row.lagged_moves) > 0)
    throw new Error(`hermes-agg: ${row.lagged_moves} token movements on ${options.dateString} are missing an hourly price Dune should have`);

  if (Number(row.unpriced_txs) > 0)
    console.log(`hermes-agg: ${row.unpriced_txs} swaps on ${options.dateString} moved only tokens Dune doesn't price, counted as $0`);

  const dailyVolume = options.createBalances();
  dailyVolume.addUSDValue(Number(row.volume ?? 0));
  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.SOLANA],
  start: "2026-12-11",
  dependencies: [Dependencies.DUNE],
  isExpensiveAdapter: true,
  doublecounted: true,
  methodology: {
    Volume:
      "USD value of the swaps Hermes builds for its users, routed through Jupiter and identified by Hermes's read-only account on the swap's Jito tip: for each successful swap, the larger of what left and what reached the signing wallet, at Dune's hourly prices, excluding the network fee and the Jito tip. Deposits into lending and staking protocols without a swap are not counted. Double counted with Jupiter.",
  },
};

export default adapter;
