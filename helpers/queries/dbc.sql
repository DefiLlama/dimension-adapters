WITH
    dbc_pools AS (
        SELECT DISTINCT
            account_config,
            account_quote_mint
        FROM meteora_solana.dynamic_bonding_curve_call_initialize_virtual_pool_with_spl_token
        WHERE call_tx_signer = '{{tx_signer}}'
    ),
    pool_creators AS (
        -- every pool on those configs, including pools other wallets initialized
        SELECT i.account_pool, MAX(i.account_creator) AS pool_creator
        FROM meteora_solana.dynamic_bonding_curve_call_initialize_virtual_pool_with_spl_token i
        JOIN (SELECT DISTINCT account_config FROM dbc_pools) p ON i.account_config = p.account_config
        GROUP BY i.account_pool
    ),
    config_fees AS (
        -- the partner share of the trading fee is claimed by the config's fee claimer
        SELECT config, MAX(creator_fee_pct) AS creator_fee_pct, MAX(fee_claimer) AS fee_claimer
        FROM (
            SELECT
                c.config,
                CAST(JSON_EXTRACT_SCALAR(c.config_parameters, '$.creator_trading_fee_percentage') AS INTEGER) AS creator_fee_pct,
                c.fee_claimer
            FROM meteora_solana.dynamic_bonding_curve_evt_evtcreateconfigv2 c
            JOIN dbc_pools p ON c.config = p.account_config
            UNION ALL
            -- configs created through create_config carry the share in ConfigParameters
            SELECT
                c.account_config AS config,
                CAST(JSON_EXTRACT_SCALAR(c.config_parameters, '$.ConfigParameters.creator_trading_fee_percentage') AS INTEGER) AS creator_fee_pct,
                c.account_fee_claimer AS fee_claimer
            FROM meteora_solana.dynamic_bonding_curve_call_create_config c
            JOIN dbc_pools p ON c.account_config = p.account_config
        )
        GROUP BY config
    ),
    swap_events AS (
        SELECT
            s.config,
            p.account_quote_mint,
            CAST(JSON_EXTRACT_SCALAR(s.swap_result, '$.SwapResult.trading_fee') AS DECIMAL(38,0)) AS trading_fee,
            CAST(JSON_EXTRACT_SCALAR(s.swap_result, '$.SwapResult.protocol_fee') AS DECIMAL(38,0)) AS protocol_fee,
            CAST(JSON_EXTRACT_SCALAR(s.swap_result, '$.SwapResult.referral_fee') AS DECIMAL(38,0)) AS referral_fee,
            COALESCE(c.creator_fee_pct, 0) AS creator_fee_pct,
            c.fee_claimer,
            pc.pool_creator
        FROM meteora_solana.dynamic_bonding_curve_evt_evtswap s
        JOIN dbc_pools p ON s.config = p.account_config
        LEFT JOIN config_fees c ON s.config = c.config
        LEFT JOIN pool_creators pc ON s.pool = pc.account_pool
        WHERE s.evt_executing_account = 'dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN'
            AND s.evt_block_time >= from_unixtime({{start}})
            AND s.evt_block_time < from_unixtime({{end}})
    )
SELECT
    account_quote_mint AS quote_mint,
    SUM(COALESCE(trading_fee, 0)) AS total_trading_fees,
    SUM(COALESCE(protocol_fee, 0)) AS total_protocol_fees,
    SUM(COALESCE(referral_fee, 0)) AS total_referral_fees,
    SUM(COALESCE(trading_fee * (100 - creator_fee_pct) / 100, 0)) AS total_partner_trading_fees,
    -- the launchpad's own trading fees: the partner share on configs whose fee claimer is the launchpad's signer or
    -- its fee wallet, and the creator share on pools whose creator is one of them
    SUM(COALESCE(trading_fee * (100 - creator_fee_pct) / 100, 0) * CASE WHEN fee_claimer IN ('{{tx_signer}}', '{{partner_fee_claimer}}') THEN 1 ELSE 0 END
        + COALESCE(trading_fee * creator_fee_pct / 100, 0) * CASE WHEN pool_creator IN ('{{tx_signer}}', '{{partner_fee_claimer}}') THEN 1 ELSE 0 END) AS total_launchpad_trading_fees,
    -- partner share on configs whose fee claimer is neither the launchpad nor the pool's own creator
    SUM(COALESCE(trading_fee * (100 - creator_fee_pct) / 100, 0) * CASE WHEN COALESCE(fee_claimer, '') NOT IN ('{{tx_signer}}', '{{partner_fee_claimer}}') AND (pool_creator IS NULL OR COALESCE(fee_claimer, '') <> pool_creator) THEN 1 ELSE 0 END) AS total_other_claimer_trading_fees
FROM swap_events
GROUP BY account_quote_mint
