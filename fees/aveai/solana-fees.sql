WITH ave_routes AS (
  SELECT
    tx_id,
    outer_instruction_index,
    CASE varbinary_substring(data, 1, 8)
      WHEN 0x72960dc08cfcdd1f THEN element_at(account_arguments, 6)  -- RouteSwap
      WHEN 0x510966bc38c2a495 THEN element_at(account_arguments, 7)  -- RouteSwapV2
      WHEN 0x1238c617cdd2a8ea THEN element_at(account_arguments, 12) -- FulfillOrderViaRouteSwap
    END AS fee_account
  FROM solana.instruction_calls
  WHERE TIME_RANGE
    AND executing_account = '{{program}}'
    AND tx_success
    AND NOT is_inner
), direct_calls AS (
  -- Match only transfers Ave invokes directly so transfers within downstream DEX calls are excluded.
  SELECT tx_id, outer_instruction_index, inner_instruction_index
  FROM solana.instruction_calls
  WHERE TIME_RANGE
    AND outer_executing_account = '{{program}}'
    AND tx_success
    AND stack_height = 2
), transfers AS (
  SELECT
    tx_id,
    outer_instruction_index,
    inner_instruction_index,
    COALESCE(to_token_account, to_owner) AS destination,
    CASE token_mint_address
      WHEN 'So11111111111111111111111111111111111111111' THEN '{{wsol}}'
      ELSE token_mint_address
    END AS mint,
    amount
  FROM tokens_solana.transfers
  WHERE TIME_RANGE
    AND outer_executing_account = '{{program}}'
    AND action = 'transfer'
    AND token_mint_address IS NOT NULL
    AND COALESCE(from_token_account, from_owner) IS DISTINCT FROM COALESCE(to_token_account, to_owner)
    AND (from_owner IS NULL OR from_owner IS DISTINCT FROM to_owner)
)
SELECT t.mint, CAST(SUM(t.amount) AS VARCHAR) AS amount
FROM ave_routes a
JOIN transfers t
  ON t.tx_id = a.tx_id
  AND t.outer_instruction_index = a.outer_instruction_index
  AND t.destination = a.fee_account
JOIN direct_calls c
  ON c.tx_id = t.tx_id
  AND c.outer_instruction_index = t.outer_instruction_index
  AND c.inner_instruction_index = t.inner_instruction_index
GROUP BY t.mint
