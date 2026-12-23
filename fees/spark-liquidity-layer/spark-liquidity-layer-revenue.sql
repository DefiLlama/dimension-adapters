-- Sparklend rows: gross_yield_usd is the ALM proxy's share of SparkLend borrower interest BEFORE the reserve factor
-- (the ALM proxy's supply times the market's utilization times its borrow rate, per year), plus partner
-- rewards on some markets (PYUSD, RLUSD). fees/spark already books the reserve factor on all SparkLend borrower interest
-- as revenue, so take the reserve factor on the interest part out of this adapter's fees and revenue:
-- ALM supply * price * utilization * borrow rate * reserve factor / 365, with the reserve factor in force on chain each hour of the day.
-- The rewards carry no reserve factor and stay.
with borrow_rates as (
    select
        t.symbol as token_symbol,
        -- last rate of the day, ordered by (block, log index): a block can hold several updates
        max_by(e.variableBorrowRate, e.evt_block_number * 100000 + e.evt_index) / 1e27 as borrow_rate
    from spark_protocol_ethereum.pool_evt_reservedataupdated e
    join tokens.erc20 t
        on t.blockchain = 'ethereum'
        and t.contract_address = e.reserve
    where e.evt_block_time >= cast(date '{{dt}}' as timestamp) - interval '7' day
      and e.evt_block_time < cast(date '{{dt}}' as timestamp) + interval '1' day
    group by 1
),
reserve_factors as (
    -- SparkLend's reserve factor in force at the start of each hour of the day, averaged over the 24 hours, as fees/spark
    -- books each hour: the latest ReserveFactorChanged by then, ordered by (block, log index) because one block can hold
    -- several changes (USDS 0 -> 1 -> 0 bps on 2025-01-28); none means 0
    select token_symbol, sum(reserve_factor) / 24 as reserve_factor
    from (
        select
            t.symbol as token_symbol,
            h.hour_start,
            coalesce(max_by(e.newReserveFactor / 1e4, e.evt_block_number * 100000 + e.evt_index) filter (where e.evt_block_time <= h.hour_start), 0) as reserve_factor
        from spark_protocol_ethereum.poolconfigurator_evt_reservefactorchanged e
        join tokens.erc20 t
            on t.blockchain = 'ethereum'
            and t.contract_address = e.asset
        cross join unnest(sequence(cast(date '{{dt}}' as timestamp), cast(date '{{dt}}' as timestamp) + interval '23' hour, interval '1' hour)) as h(hour_start)
        where e.evt_block_time < cast(date '{{dt}}' as timestamp) + interval '1' day
        group by 1, 2
    )
    group by 1
),
sparklend_reserve_factor as (
    select
        s.token_symbol,
        s.alm_supply_amount * s.price_usd * s.utilization * r.borrow_rate * coalesce(f.reserve_factor, 0) / 365 as reserve_factor_usd
    from dune.sparkdotfi.spark_sparklend_actual_revenue_daily s
    join borrow_rates r
        on r.token_symbol = s.token_symbol
    left join reserve_factors f
        on f.token_symbol = s.token_symbol
    where s.dt = date '{{dt}}'
      and s.blockchain = 'ethereum'
)
select
    s.dt,
    s.protocol_name,
    s.token_symbol,
    rf.reserve_factor_usd,
    s.revenue_usd - coalesce(rf.reserve_factor_usd, 0) as revenue,
    s.gross_yield_usd - coalesce(rf.reserve_factor_usd, 0) as fees
from dune.sparkdotfi.spark_sll_actual_revenue_daily s
left join sparklend_reserve_factor rf
    on s.protocol_name = 'Sparklend'
    and rf.token_symbol = s.token_symbol
where s.dt = date '{{dt}}'
    -- swap rows hold the gain or loss on Spark's own stablecoin swaps, with no yield and no funding costs (https://dune.com/queries/5870774)
    and s."protocol-token" not like '% Swap'
