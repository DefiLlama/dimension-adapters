import ADDRESSES from "../../helpers/coreAssets.json";
import { CHAIN } from "../../helpers/chains";
import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { queryDuneSql } from "../../helpers/dune";

// Read-only account Hermes adds to the Jito tip of every swap it builds: https://www.hermesagg.xyz/docs/privacy#public
const HERMES_SWAP_MARK = "jitodontfront1111111111Hermes11111111111111";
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

const fetch = async (options: FetchOptions) => {
  if (options.endTimestamp > Date.now() / 1e3 - DUNE_INDEXING_DELAY)
    throw new Error("hermes-agg: day ended less than 10 hours ago, waiting for Dune Solana indexing");

  const rows = await queryDuneSql(options, `
    WITH txs AS (
      SELECT id AS tx_id, fee
      FROM solana.transactions
      WHERE TIME_RANGE
        AND success
        AND contains(account_keys, '${HERMES_SWAP_MARK}')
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
    )
    SELECT SUM(GREATEST(out_usd, in_usd)) AS volume FROM per_tx
  `);

  if (!rows?.length) throw new Error(`hermes-agg: no Dune result for ${options.dateString}`);

  const dailyVolume = options.createBalances();
  dailyVolume.addUSDValue(Number(rows[0].volume ?? 0));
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
