// Hermes's volume adapter for DefiLlama. Copy this file to aggregators/hermes-agg/index.ts in a fork of
// github.com/DefiLlama/dimension-adapters (docs/DEFILLAMA.md in the Hermes repo says how). It imports from that repo.

import { CHAIN } from "../../helpers/chains";
import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { queryDuneSql } from "../../helpers/dune";

// Every transaction Hermes builds names one of these read-only accounts, and no one else's transactions do:
// a swap carries Jito's DontFront marker with Hermes's name on its tip, everything else Hermes's own mark on a transfer
// of 0 SOL from the wallet to itself. Neither account holds anything or signs. https://www.hermesagg.xyz/docs/privacy#public
const HERMES_MARK = "HermesAgg11111111111111111111111111111111111";
const HERMES_SWAP_MARK = "jitodontfront1111111111Hermes11111111111111";
const WRAPPED_SOL = "So11111111111111111111111111111111111111112";
// Jito's tip accounts: a Hermes swap pays one a tip of at most 0.0001 SOL, which is a cost, not volume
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

const SWAPS = "Swaps";
const DEPOSITS_AND_WITHDRAWALS = "Deposits and withdrawals";

// Solana's data reaches Dune with a lag: a day counts only once Dune holds its last 10 minutes
const INDEXING_SLACK_SECONDS = 600;

const fetch = async (options: FetchOptions) => {
  // For each Hermes transaction: what moved in and out of the wallet that signed it (SOL in the wallet itself, tokens in
  // the accounts it owns), netted per token and priced at Dune's price for that hour. Its volume is what left the wallet
  // or what reached it, whichever is larger. Hermes's transactions have one signer, the wallet, which pays the fee: the
  // fee and any Jito tip are added back to its SOL, so costs never count as volume.
  // prices.hour has no block_time column, so TIME_RANGE can't cover it: its own bounds keep the join to the day.
  const rows = await queryDuneSql(
    options,
    `
    WITH txs AS (
      SELECT
        id AS tx_id,
        fee,
        CASE WHEN contains(account_keys, '${HERMES_SWAP_MARK}') THEN 'swap' ELSE 'move' END AS kind
      FROM solana.transactions
      WHERE TIME_RANGE
        AND success
        AND (contains(account_keys, '${HERMES_MARK}') OR contains(account_keys, '${HERMES_SWAP_MARK}'))
    ),
    activity AS (
      SELECT
        tx_id, block_time, address, token_mint_address, token_balance_owner, balance_change, token_balance_change,
        max(CASE WHEN signed AND token_mint_address IS NULL THEN address END) OVER (PARTITION BY tx_id) AS wallet,
        sum(CASE WHEN token_mint_address IS NULL AND address IN (${JITO_TIP_ACCOUNTS.map((a) => `'${a}'`).join(", ")}) THEN balance_change ELSE 0 END)
          OVER (PARTITION BY tx_id) AS tip
      FROM solana.account_activity
      WHERE TIME_RANGE
        AND tx_success
        AND tx_id IN (SELECT tx_id FROM txs)
    ),
    moves AS (
      SELECT
        a.tx_id,
        date_trunc('hour', a.block_time) AS hour,
        from_base58(COALESCE(token_mint_address, '${WRAPPED_SOL}')) AS mint,
        SUM(
          CASE
            WHEN a.token_mint_address IS NULL AND a.address = a.wallet
              THEN CAST(a.balance_change + t.fee + a.tip AS DOUBLE) / 1e9
            WHEN a.token_mint_address IS NOT NULL AND a.token_balance_owner = a.wallet THEN CAST(a.token_balance_change AS DOUBLE)
            ELSE 0
          END
        ) AS amount
      FROM activity a
      JOIN txs t ON t.tx_id = a.tx_id
      GROUP BY 1, 2, 3
    ),
    per_tx AS (
      SELECT
        m.tx_id,
        SUM(CASE WHEN m.amount < 0 THEN -m.amount * p.price ELSE 0 END) AS out_usd,
        SUM(CASE WHEN m.amount > 0 THEN m.amount * p.price ELSE 0 END) AS in_usd
      FROM moves m
      JOIN prices.hour p
        ON p.blockchain = 'solana'
        AND p.contract_address = m.mint
        AND p.timestamp = m.hour
        AND p.timestamp >= from_unixtime(${options.startTimestamp})
        AND p.timestamp < from_unixtime(${options.endTimestamp})
      GROUP BY m.tx_id
    ),
    indexed AS (
      SELECT to_unixtime(max(block_time)) AS last_block
      FROM solana.transactions
      WHERE TIME_RANGE
    ),
    priced AS (
      SELECT to_unixtime(max(timestamp)) AS last_price_hour
      FROM prices.hour
      WHERE blockchain = 'solana'
        AND contract_address = from_base58('${WRAPPED_SOL}')
        AND timestamp >= from_unixtime(${options.startTimestamp})
        AND timestamp < from_unixtime(${options.endTimestamp})
    )
    SELECT
      (SELECT SUM(GREATEST(p.out_usd, p.in_usd)) FROM per_tx p JOIN txs t ON t.tx_id = p.tx_id WHERE t.kind = 'swap') AS swap_volume,
      (SELECT SUM(GREATEST(p.out_usd, p.in_usd)) FROM per_tx p JOIN txs t ON t.tx_id = p.tx_id WHERE t.kind = 'move') AS move_volume,
      (SELECT count(*) FROM txs) AS transactions,
      (SELECT last_block FROM indexed) AS last_block,
      (SELECT last_price_hour FROM priced) AS last_price_hour
    `
  );

  const row = rows?.[0];
  // A day Dune hasn't finished indexing throws, so a lag is never stored as $0
  if (!row || row.last_block == null || Number(row.last_block) < options.endTimestamp - INDEXING_SLACK_SECONDS) {
    throw new Error(`Hermes: Dune has not indexed Solana up to ${new Date(options.endTimestamp * 1000).toISOString()} yet`);
  }

  // A day whose last hour Dune hasn't priced yet throws too, so missing prices never store an undercount
  if (row.last_price_hour == null || Number(row.last_price_hour) < options.endTimestamp - 3600) {
    throw new Error(`Hermes: Dune has no hourly prices up to ${new Date(options.endTimestamp * 1000).toISOString()} yet`);
  }

  // Indexed, and no Hermes transaction that day: no volume
  const dailyVolume = options.createBalances();
  dailyVolume.addUSDValue(Number(row.swap_volume ?? 0), SWAPS);
  dailyVolume.addUSDValue(Number(row.move_volume ?? 0), DEPOSITS_AND_WITHDRAWALS);
  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 1, // Dune: one query per day
  fetch,
  chains: [CHAIN.SOLANA],
  start: "2026-12-07", // the first day Hermes's swaps carried its DontFront account
  dependencies: [Dependencies.DUNE],
  isExpensiveAdapter: true,
  doublecounted: true,
  methodology: {
    Volume:
      "Hermes compares Solana yield routes and builds unsigned transactions that users sign in their own wallets. Every transaction it builds names one of two Hermes accounts (HermesAgg11111111111111111111111111111111111, or jitodontfront1111111111Hermes11111111111111 on a swap's Jito tip). Volume is the USD value each of those transactions moved for the wallet that signed it: what left the wallet or what reached it, whichever is larger, at Dune's price for that hour, with the network fee and any Jito tip left out. Each transaction counts once, so a move made in two transactions counts twice. Only successful transactions count. Double counted: deposits land in Kamino, Jupiter Lend, Project 0, stake pools and Nysa's vault, and swaps route through Jupiter.",
  },
  breakdownMethodology: {
    Volume: {
      [SWAPS]:
        "Transactions with a Jupiter swap and its Jito tip, which carries Hermes's DontFront account: deposits that buy a staking token, deposits paid with another token, withdrawals into another token and Reroutes that swap.",
      [DEPOSITS_AND_WITHDRAWALS]:
        "Transactions without a swap, which carry Hermes's own account on a transfer of 0 SOL from the wallet to itself: deposits straight into a protocol (Kamino Lend and vaults, Jupiter Lend, Project 0, Marinade, stake pools), withdrawals from one, and the rare swap too large to carry a Jito tip. Counted from 17 Dec 2026, when the mark went live.",
    },
  },
};

export default adapter;
