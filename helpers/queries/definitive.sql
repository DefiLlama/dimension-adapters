WITH params AS (
  SELECT
    {{collector}} AS collector,
    from_unixtime({{start}}) AS t0,
    from_unixtime({{end}}) AS t1,
    0x0000000000000000000000000000000000000000 as zero_address,
    0xe8f7c89C5eFa061e340f2d2F206EC78FD8f7e124 as uniswap_v3, -- uniswap v3 WBTC-cbBTC
    0xE0554a476A092703abdB3Ef35c80e0D76d32939F as uniswap_v3_usdc, -- uniswap v3 USDC
    0xeF1eC136931Ab5728B0783FD87D109c9D15D31F1 as across -- I think this is across protocol
),

usdc_by_chain AS (
  SELECT * FROM (
    VALUES
      ('arbitrum',    0xaf88d065e77c8cC2239327C5EDb3A432268e5831),
      ('base',        0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913),
      ('ethereum',    0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48),
      ('ethereum',    0xdAC17F958D2ee523a2206206994597C13D831ec7), -- USDT
      ('ethereum',    0x6B175474E89094C44Da98b954EedeAC495271d0F), -- DAI
      ('ethereum',    0xdC035D45d973E3EC169d2276DDab16f1e407384F), -- USDS
      ('ethereum',    0x4c9EDD5852cd905f086C759E8383e09bff1E68B3), -- USDe
      ('ethereum',    0x40D16FC0246aD3160Ccc09B8D0D3A2cD28aE6C2f), -- GHO
      ('ethereum',    0x6c3ea9036406852006290770BEdFcAbA0e23A0e8), -- PYUSD
      ('ethereum',    0x8d0D000Ee44948FC98c9B98A4FA4921476f08B0d), -- USD1
      ('polygon',     0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174),
      ('avalanche_c', 0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E),
      ('optimism',    0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85), 
      ('bnb',         0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d),
      ('bnb',         0x55d398326f99059fF775485246999027B3197955),
      ('robinhood',   0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168), -- USDG
      ('ink',         0x2D270e6886d130D724215A266106e6832161EAEd),
      ('arc',         0x3600000000000000000000000000000000000000), -- USDC (native gas token)
      ('hyperevm',    0xb88339CB7199b77E23DB6e890353E22632Ba630f), -- USDC
      ('hyperevm',    0xB8CE59FC3717ada4C02eaDF9682A9e934F625ebb)  -- USDT0
  ) AS t(blockchain, contract_address)
),

filtered_transfers AS (
  SELECT
    t.block_time,
    t.blockchain,
    t.contract_address,
    t.amount,
    t.amount_usd,
    t."to",
    t."tx_to", 
    t."tx_from"
  FROM tokens.transfers t
  CROSS JOIN params p
  WHERE t.block_time >= p.t0
    AND t.block_time < p.t1
    AND t.blockchain IN ('base','ethereum','polygon','arbitrum','avalanche_c','optimism','bnb','robinhood','ink','arc','hyperevm')
    AND t."to" = p.collector
    AND t."tx_to" <> p.collector
    AND t."tx_from" <> p.zero_address    -- Early address filtering
    AND t."tx_from" <> p.uniswap_v3     -- Early address filtering
    AND t."tx_from" <> p.uniswap_v3_usdc -- Early address filtering  
    AND t."tx_from" <> p.across         -- Early address filtering
    AND t.amount <= 3000                -- General amount filter
),

xfers AS (
  SELECT
    t.block_time,
    t.blockchain,
    t.amount,
    COALESCE(t.amount_usd, t.amount) AS amount_usd -- all tokens above are USD stablecoins, and Dune leaves some unpriced (ink, hyperevm USDC)
  FROM filtered_transfers t
  JOIN usdc_by_chain u
    ON t.blockchain = u.blockchain
   AND t.contract_address = u.contract_address
  CROSS JOIN params p
  WHERE COALESCE(t.amount_usd, t.amount) <= 3000 -- Stablecoin-specific USD amount filter
)

SELECT
  blockchain,
  COUNT(*)        AS tx_count,
  SUM(amount_usd) AS total_amount_usdc,
  AVG(amount_usd) AS usd_per_tx,
  SUM(amount)     AS total_amount,
  AVG(amount)     AS avg_per_tx
FROM xfers
GROUP BY 1
ORDER BY blockchain
