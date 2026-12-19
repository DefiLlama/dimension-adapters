-- The IDL defines the first two DepositWithFee arguments as little-endian u64 amounts.
-- StableFlow keeps the difference between the transferred amount and the amount sent to Circle.
-- https://github.com/stableflow-ai/stableflow-app-frontend/blob/main/src/services/cctp/stableflow.json
WITH readiness AS (
  -- Check the same feed for instructions beyond the end of this day.
  SELECT EXISTS (
    SELECT 1 FROM solana.instruction_calls WHERE block_date = DATE '{{day}}' + INTERVAL '1' DAY
  ) AS indexed
), deposits AS (
  SELECT
    element_at(account_arguments, 3) AS mint,
    CAST(varbinary_to_uint256(varbinary_reverse(varbinary_substring(data, 9, 8))) AS DECIMAL(38, 0))
      - CAST(varbinary_to_uint256(varbinary_reverse(varbinary_substring(data, 17, 8))) AS DECIMAL(38, 0)) AS fee
  FROM solana.instruction_calls
  WHERE block_date = DATE '{{day}}'
    AND executing_account = '{{wrapper}}'
    AND tx_success
    AND varbinary_substring(data, 1, 8) = 0x75e7488c00b9a271
), fees AS (
  SELECT
    mint,
    CAST(SUM(fee) AS VARCHAR) AS amount,
    COUNT_IF(fee IS NULL OR fee < 0) AS invalid_deposits
  FROM deposits
  GROUP BY mint
)
SELECT readiness.indexed, fees.mint, fees.amount, fees.invalid_deposits
FROM readiness
LEFT JOIN fees ON readiness.indexed
