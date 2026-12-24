-- Queries Rhea Dex (formerly Ref Finance) swaps on NEAR for a single day
-- One row per combination of pool, trader, token sold and token bought
-- https://github.com/rhea-finance/cross-chain-sdk/blob/main/src/config/config.ts
WITH readiness AS (
  SELECT
    EXISTS (SELECT 1 FROM near.logs WHERE block_date = DATE '{{day}}' + INTERVAL '1' DAY)
    AND EXISTS (SELECT 1 FROM near.actions WHERE block_date = DATE '{{day}}' + INTERVAL '1' DAY)  -- The day is complete once both tables the query reads have rows from the next day
    AS indexed
), exchange_hops AS (
  SELECT
    receipt_id,
    parts,
    element_at(parts, 3) AS token_in,
    element_at(parts, 6) AS token_out,
    row_number() OVER (
      PARTITION BY receipt_id, element_at(parts, 3), element_at(parts, 6)
      ORDER BY log_index
    ) AS hop
  FROM (
    SELECT
      receipt_id,
      index_in_execution_outcome_logs AS log_index,
      -- without the fee suffix: [verb, amount in, token in, 'for', amount out, token out]
      split(split_part(log, ',', 1), ' ') AS parts
    FROM near.logs
    WHERE block_date = DATE '{{day}}'
      AND executor_account_id = 'v2.ref-finance.near'
      AND execution_status IN ('SUCCESS_VALUE', 'SUCCESS_RECEIPT_ID')
      AND (starts_with(log, 'Swapped ') OR starts_with(log, 'Swap_by_output '))
      AND log LIKE '% for %'
  )
), exchange_pools AS (
  SELECT
    receipt_id,
    tx_from,
    token_in,
    token_out,
    row_number() OVER (
      PARTITION BY receipt_id, token_in, token_out
      ORDER BY index_in_action_receipt, ord
    ) AS hop,
    pool_id
  FROM (
    SELECT
      receipt_id,
      index_in_action_receipt,
      tx_from,
      TRY(json_parse(from_utf8(from_base64(action_function_call_call_args_base64)))) AS args
    FROM near.actions
    WHERE block_date = DATE '{{day}}'
      AND receipt_receiver_account_id = 'v2.ref-finance.near'
      AND action_kind = 'FUNCTION_CALL'
      AND receipt_id IN (SELECT receipt_id FROM exchange_hops)
  )
  CROSS JOIN UNNEST(TRY_CAST(COALESCE(
    json_extract(args, '$.actions'),
    json_extract(json_extract_scalar(args, '$.msg'), '$.actions')
  ) AS ARRAY(ROW(pool_id VARCHAR, token_in VARCHAR, token_out VARCHAR)))) WITH ORDINALITY AS t(pool_id, token_in, token_out, ord)
  WHERE pool_id IS NOT NULL
), exchange_swaps AS (
  SELECT
    'exchange' AS venue,
    p.pool_id,
    p.tx_from AS trader,
    h.token_in,
    h.token_out,
    CAST(element_at(h.parts, 2) AS DOUBLE) AS amount_in,
    CAST(element_at(h.parts, 5) AS DOUBLE) AS amount_out,
    0e0 AS total_fee,
    0e0 AS protocol_fee,
    0e0 AS referral_fee
  FROM exchange_hops h
  LEFT JOIN exchange_pools p
    ON p.receipt_id = h.receipt_id AND p.token_in = h.token_in AND p.token_out = h.token_out AND p.hop = h.hop
), dcl_events AS (
  SELECT json_parse(substr(log, length('EVENT_JSON:') + 1)) AS event
  FROM near.logs
  WHERE block_date = DATE '{{day}}'
    AND executor_account_id = 'dclv2.ref-labs.near'
    AND execution_status IN ('SUCCESS_VALUE', 'SUCCESS_RECEIPT_ID')
    AND starts_with(log, 'EVENT_JSON:')
    AND log LIKE '%"standard":"dcl.ref"%'
    AND log LIKE '%"event":"swap%' -- "swap" for swaps by input and limit orders that swap, "swap_desire" for swaps by output
), dcl_swaps AS (
  SELECT 'dcl' AS venue, swap.*
  FROM dcl_events
  CROSS JOIN UNNEST(CAST(json_extract(event, '$.data') AS ARRAY(ROW(
    pool_id VARCHAR,
    swapper VARCHAR,
    token_in VARCHAR,
    token_out VARCHAR,
    amount_in DOUBLE,
    amount_out DOUBLE,
    total_fee DOUBLE,
    protocol_fee DOUBLE,
    referral_fee DOUBLE
  )))) AS swap(pool_id, trader, token_in, token_out, amount_in, amount_out, total_fee, protocol_fee, referral_fee)
  WHERE json_extract_scalar(event, '$.event') IN ('swap', 'swap_desire')
), swaps AS (
  SELECT all_swaps.*, count(*) OVER (PARTITION BY venue, pool_id, trader) AS trader_swaps
  FROM (SELECT * FROM exchange_swaps UNION ALL SELECT * FROM dcl_swaps) all_swaps
), results AS (
  SELECT
    venue,
    pool_id,
    IF(trader_swaps >= {{min_swaps}}, trader) AS trader,
    token_in,
    token_out,
    count(*) AS swaps,
    sum(amount_in) AS amount_in,
    sum(amount_out) AS amount_out,
    sum(total_fee) AS total_fee,
    sum(protocol_fee) AS protocol_fee,
    sum(referral_fee) AS referral_fee
  FROM swaps
  GROUP BY 1, 2, 3, 4, 5
)
SELECT readiness.indexed, results.*
FROM readiness
LEFT JOIN results ON readiness.indexed
