-- JitoSOL Related Fees
WITH
    jitostake_pool_fees AS (
        -- Withdrawal Fees / Rewards Fee / Orphaned Acc Fees from query_4908703 logic
        -- 6wY8t... is the old manager fee account, replaced by feeeFLL... around 2023-12
        SELECT
            block_date,
            amount / 1e9 AS jitoSOL_amt,
            amount_usd AS usd_amt
        FROM
            tokens_solana.transfers
        WHERE
            -- any program can trigger the epoch fee mint; Tip Router (counted below) and Boost mints are not that fee
            (
                outer_executing_account IN ('SPoo1Ku8WFXoNDMHPsrGSTSG1Y47rzgn41SLUNakuHy', 'SMPLecH534NA9acpos4G6x7uf3LWbCAwZQE9e8ZekMu')
                OR (action = 'mint' AND outer_executing_account NOT IN ('RouterBmuRBkPUbgEDMtdvTZ75GBdSREZR5uGUxxxpb', 'BoostxbPp2ENYHGcTLYt1obpcY13HE4NojdqNWdzqSSb'))
            )
            AND (to_token_account = 'feeeFLLsam6xZJFc6UQFrHqkvVt4jfmVvi2BRLkUZ4i' OR to_token_account = '8yoigZfzZ1nNaadumY9uPVD118225UYHTDpmjpr2nrSa' OR to_token_account = '6wY8tM91fQqX6aFgH3W9haPpuXqzHDVhV7HDS31xGwEt')
            -- exclude balance migrations between fee accounts (e.g. 5941.9 jitoSOL moved
            -- 6wY8t -> feeeFLL on 2023-12-07 when the manager fee account changed)
            AND (from_token_account IS NULL OR from_token_account NOT IN ('feeeFLLsam6xZJFc6UQFrHqkvVt4jfmVvi2BRLkUZ4i', '8yoigZfzZ1nNaadumY9uPVD118225UYHTDpmjpr2nrSa', '6wY8tM91fQqX6aFgH3W9haPpuXqzHDVhV7HDS31xGwEt'))
            AND block_date >= FROM_UNIXTIME({{start}})
            AND block_date < FROM_UNIXTIME({{end}})
    ),
    interceptor_fees AS (
        -- Interceptor Fees from query_4908750 logic
        SELECT
            block_date,
            amount / 1e9 AS jitoSOL_amt,
            amount_usd AS usd_amt
        FROM
            tokens_solana.transfers
        WHERE
            (to_owner = '5eosrve6LktMZgVNszYzebgmmC7BjLK8NoWyRQtcmGTF' OR to_owner = 'GSyXx6WRm2o6Qu4RWxTH17swLZKpTKQdQTS2uGcus1NF')
            AND outer_executing_account = '5TAiuAh3YGDbwjEruC1ZpXTJWdNDS7Ur7VeqNNiHMmGV'
            AND token_mint_address = 'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn'
            AND block_date >= FROM_UNIXTIME({{start}})
            AND block_date < FROM_UNIXTIME({{end}})
    ),
    tip_router_fees AS (
        -- Tip Router Fees from https://dune.com/queries/4908531
        SELECT
            block_date,
            amount / 1e9 AS jitoSOL_amt,
            amount_usd AS usd_amt
        FROM
            tokens_solana.transfers
        WHERE
            (to_owner = '5eosrve6LktMZgVNszYzebgmmC7BjLK8NoWyRQtcmGTF' OR to_owner = 'GSyXx6WRm2o6Qu4RWxTH17swLZKpTKQdQTS2uGcus1NF')
            AND outer_executing_account = 'RouterBmuRBkPUbgEDMtdvTZ75GBdSREZR5uGUxxxpb'
            AND token_mint_address = 'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn'
            AND block_date >= FROM_UNIXTIME({{start}})
            AND block_date < FROM_UNIXTIME({{end}})
    ),
    bam_mev_tips AS (
        -- Mev Tips JIP24 (SOL) from query_5725652 logic
        SELECT
            a.block_date,
            a.balance_change / 1e9 AS jitoSOL_amt,
            p_sol.price * a.balance_change / 1e9 AS usd_amt
        FROM solana.account_activity a
        LEFT JOIN prices.minute AS p_sol
            ON DATE_TRUNC('minute', a.block_time) = p_sol.timestamp
            AND p_sol.blockchain = 'solana'
            AND p_sol.contract_address = FROM_BASE58('So11111111111111111111111111111111111111112')
            AND p_sol.timestamp >= FROM_UNIXTIME({{start}})
            AND p_sol.timestamp < FROM_UNIXTIME({{end}})
        WHERE a.block_date >= date('2025-08-01')
            AND a.block_date >= FROM_UNIXTIME({{start}})
            AND a.block_date < FROM_UNIXTIME({{end}})
            AND (a.address = '5eosrve6LktMZgVNszYzebgmmC7BjLK8NoWyRQtcmGTF' OR a.address = 'GSyXx6WRm2o6Qu4RWxTH17swLZKpTKQdQTS2uGcus1NF')
            AND a.address_prefix IN ('5e', 'GS')
            -- transactions that include the Tip Payment program, found through account_activity (pruned by
            -- address_prefix) instead of scanning a full day of solana.transactions for account_keys
            AND a.tx_id IN (
                SELECT tx_id
                FROM solana.account_activity
                WHERE block_date >= FROM_UNIXTIME({{start}})
                    AND block_date < FROM_UNIXTIME({{end}})
                    AND address = 'T1pyyaTNZsKv2WcRAB8oVnk93mLJw2XzjtVYqCsaHqt'
                    AND address_prefix = 'T1'
            )
    ),
    jtx_fees AS (
        -- The DAO's share of JTX platform fees (JIP-38, 80%): the JTX program's sweep swaps users' fee balances into JTO
        -- and sends 80% of it to the DAO wallet. The other 20% goes to 8DBak2z2..., which holds the JTX program's upgrade
        -- authority (JIP-38's development share), and is not counted.
        SELECT
            block_date,
            amount / 1e9 AS jto_amt
        FROM
            tokens_solana.transfers
        WHERE
            (to_owner = '5eosrve6LktMZgVNszYzebgmmC7BjLK8NoWyRQtcmGTF' OR to_owner = 'GSyXx6WRm2o6Qu4RWxTH17swLZKpTKQdQTS2uGcus1NF')
            AND outer_executing_account = 'JTXJTXfr1wVRMEzqiPhXUr69zJtfGuLh5qEiXG772Zj'
            AND token_mint_address = 'jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL'
            AND block_date >= FROM_UNIXTIME({{start}})
            AND block_date < FROM_UNIXTIME({{end}})
    )
SELECT
    -- raw jitoSOL amount, priced in the adapter: dune amount_usd is null before 2024 so usd_amt
    -- cannot cover the old fee account history
    (SELECT COALESCE(SUM(jitoSOL_amt), 0) FROM jitostake_pool_fees) AS jitostake_pool_fees,
    (SELECT COALESCE(SUM(usd_amt), 0) FROM interceptor_fees) AS interceptor_fees,
    (SELECT COALESCE(SUM(usd_amt), 0) FROM tip_router_fees) AS tip_router_fees,
    (SELECT COALESCE(SUM(usd_amt), 0) FROM bam_mev_tips) AS bam_mev_tips,
    -- raw JTO amount, priced in the adapter
    (SELECT COALESCE(SUM(jto_amt), 0) FROM jtx_fees) AS jtx_fees
