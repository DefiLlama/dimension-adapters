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
), transfers AS (
  SELECT
    tx_id,
    outer_instruction_index,
    COALESCE(to_token_account, to_owner) AS destination,
    from_owner,
    to_owner,
    CASE token_mint_address
      WHEN 'So11111111111111111111111111111111111111111' THEN '{{wsol}}'
      ELSE token_mint_address
    END AS mint,
    amount
  FROM tokens_solana.transfers
  WHERE TIME_RANGE
    AND outer_executing_account = '{{program}}'
    AND action = 'transfer'
    AND token_mint_address IN ('So11111111111111111111111111111111111111111', '{{wsol}}', '{{usdc}}', '{{usdt}}')
), fee_transfers AS (
  SELECT t.from_owner, t.to_owner, t.mint, t.amount
  FROM transfers t
  JOIN ave_routes a
    ON a.tx_id = t.tx_id
    AND a.outer_instruction_index = t.outer_instruction_index
    AND a.fee_account = t.destination
), payments AS (
  -- Ave's fee wallets also move their own funds through the fee account, so payments from a wallet that receives fees are dropped.
  SELECT mint, amount, is_payer, BOOL_OR(NOT is_payer) OVER (PARTITION BY wallet) AS receives_fees
  FROM fee_transfers
  CROSS JOIN UNNEST(ARRAY[from_owner, to_owner], ARRAY[true, false]) AS w(wallet, is_payer)
)
SELECT mint, CAST(SUM(amount) AS VARCHAR) AS amount
FROM payments
WHERE is_payer AND NOT receives_fees
GROUP BY mint
