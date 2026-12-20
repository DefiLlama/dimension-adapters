-- The referral (token_diff) and the fee payment (transfer) are separate entries of the same intent.
WITH readiness AS (
  SELECT EXISTS (
    SELECT 1 FROM near.logs WHERE block_date = DATE '{{day}}' + INTERVAL '1' DAY
  ) AS indexed
), intent_events AS (
  SELECT receipt_id, json_parse(substr(log, 12)) AS event
  FROM near.logs
  WHERE block_date = DATE '{{day}}'
    AND executor_account_id = 'intents.near'
    AND execution_status IN ('SUCCESS_VALUE', 'SUCCESS_RECEIPT_ID')
    AND log LIKE 'EVENT_JSON:%'
    AND (log LIKE '%{{recipient}}%' OR log LIKE '%{{referral}}%')
), intent_entries AS (
  SELECT
    receipt_id,
    json_extract_scalar(event, '$.event') AS event_type,
    json_extract_scalar(entry, '$.intent_hash') AS intent_hash,
    entry
  FROM intent_events
  CROSS JOIN UNNEST(CAST(json_extract(event, '$.data') AS ARRAY(JSON))) AS entries(entry)
  WHERE json_extract_scalar(event, '$.standard') = 'dip4'
    AND json_extract_scalar(event, '$.event') IN ('token_diff', 'transfer')
), attributed_entries AS (
  SELECT
    event_type,
    entry,
    COUNT_IF(event_type = 'token_diff' AND json_extract_scalar(entry, '$.referral') = '{{referral}}')
      OVER (PARTITION BY receipt_id, intent_hash) AS referral_count
  FROM intent_entries
  WHERE intent_hash IS NOT NULL
), fees AS (
  -- DIP4 transfer only: the NEP-245 mt_transfer logs the same credit again.
  SELECT token, CAST(SUM(CAST(amount AS DECIMAL(38, 0))) AS VARCHAR) AS amount
  FROM attributed_entries
  CROSS JOIN UNNEST(CAST(json_extract(entry, '$.tokens') AS MAP(VARCHAR, VARCHAR))) AS tokens(token, amount)
  WHERE event_type = 'transfer'
    AND referral_count > 0
    AND json_extract_scalar(entry, '$.receiver_id') = '{{recipient}}'
  GROUP BY token
  HAVING SUM(CAST(amount AS DECIMAL(38, 0))) > 0
)
SELECT readiness.indexed, fees.token, fees.amount
FROM readiness
LEFT JOIN fees ON readiness.indexed
