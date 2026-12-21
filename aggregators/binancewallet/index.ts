import { Dependencies, FetchOptions, FetchResult, SimpleAdapter } from "../../adapters/types";
import { queryDuneSql } from "../../helpers/dune";
import { CHAIN } from "../../helpers/chains";
import { getAllDexTokensBlacklisted } from "../../helpers/lists";
import ADDRESSES from "../../helpers/coreAssets.json";
import { LifiDiamonds } from "../../helpers/aggregators/lifi";

// LiquidMesh router and its OrderRecord event, as read by aggregators/liquidmesh
const LIQUIDMESH_ROUTER = "0x3d90f66b534dd8482b181e24655a9e8265316be9";
const LIQUIDMESH_ORDER_RECORD = "0xe5b9f85c5caca875a8b78e5b2d88de86d7793cbff3d81ea4ecbec4c2b9ad7beb";

const chainConfig: Record<string, { start: string; duneChain: string; address: string }> = {
  [CHAIN.ETHEREUM]: { start: "2025-01-01", duneChain: "ethereum", address: "0xb300000b72DEAEb607a12d5f54773D1C19c7028d" },
  [CHAIN.ARBITRUM]: { start: "2025-01-01", duneChain: "arbitrum", address: "0xb300000b72DEAEb607a12d5f54773D1C19c7028d" },
  [CHAIN.POLYGON]: { start: "2025-01-01", duneChain: "polygon", address: "0xb300000b72DEAEb607a12d5f54773D1C19c7028d" },
  [CHAIN.BSC]: { start: "2025-01-01", duneChain: "bnb", address: "0xb300000b72DEAEb607a12d5f54773D1C19c7028d" },
  [CHAIN.AVAX]: { start: "2025-01-01", duneChain: "avalanche_c", address: "0xb300000b72DEAEb607a12d5f54773D1C19c7028d" },
  [CHAIN.OPTIMISM]: { start: "2025-01-01", duneChain: "optimism", address: "0xb300000b72DEAEb607a12d5f54773D1C19c7028d" },
  [CHAIN.BASE]: { start: "2025-01-01", duneChain: "base", address: "0xb300000b72DEAEb607a12d5f54773D1C19c7028d" },
  [CHAIN.LINEA]: { start: "2025-01-01", duneChain: "linea", address: "0xe8B592a331a192d5988EFFff40586CF032e26277" },
  [CHAIN.SONIC]: { start: "2025-01-01", duneChain: "sonic", address: "0x610776e63C5ca21B92217F4c06398E5437dB6A1E" },
  [CHAIN.ERA]: { start: "2025-01-01", duneChain: "zksync", address: "0x45a0B6ac062a6F137dDC12C01E580cfed1A6F4EC" },
  [CHAIN.SOLANA]: { start: "2025-01-01", duneChain: "solana", address: "B3111yJCeHBcA1bizdJjUFPALfhAfSRnAbJzGUtnt56A" },
  [CHAIN.PLASMA]: { start: "2025-01-01", duneChain: "plasma", address: "0x610776e63C5ca21B92217F4c06398E5437dB6A1E" },
  // Same router as BSC and Base: same factory (0x13b0d85c..) and identical runtime code. Deployed 2026-07-03, first trades 2026-07-11
  [CHAIN.ROBINHOOD]: { start: "2026-07-11", duneChain: "robinhood", address: "0xb300000b72DEAEb607a12d5f54773D1C19c7028d" },
  // Same proxy runtime as the BSC router (metadata hash aside), FeeCollected to 0xb9b2d319... as on BSC. Created 2026-09-02, first trades 2026-09-04
  [CHAIN.ARC]: { start: "2026-09-04", duneChain: "arc", address: "0xb322222828d8c3e78ec32093801f0d3523600a65" },
};

const evmConfig = Object.values(chainConfig).filter((c) => c.duneChain !== "solana");
const evmFilter = evmConfig
  .map((c) => `(blockchain = '${c.duneChain}' AND tx_to = ${c.address})`)
  .join(" OR ");

const prefetch = async (options: FetchOptions) => {
  const tenHoursAgo = Date.now() - (10 * 60 * 60 * 1000);
  if ((options.toTimestamp * 1000) > tenHoursAgo) {
    throw new Error("End timestamp is less than 10 hours ago, skipping due to dune indexing delay");
  }

  const blacklisted = getAllDexTokensBlacklisted();

  const sql_query = `
    WITH solana_txs AS (
      SELECT
        tx_id
      FROM solana.account_activity
      WHERE TIME_RANGE
        AND tx_success = TRUE
        AND address = '${chainConfig[CHAIN.SOLANA].address}'
      GROUP BY 1
    ),
    -- dex trades hold one row per pool hop, so a routed swap appears several times.
    -- Keep the largest hop per trader per transaction: partitioning on the transaction
    -- alone would drop the other traders in a batched transaction.
    sol_hops AS (
      SELECT
        t.blockchain,
        t.amount_usd,
        ROW_NUMBER() OVER (PARTITION BY t.tx_id, t.trader_id ORDER BY t.amount_usd DESC) AS rn
      FROM dex_solana.trades t
      INNER JOIN solana_txs b ON t.tx_id = b.tx_id
      WHERE TIME_RANGE
        AND t.amount_usd < 10000000
    ),
    sol AS (
      SELECT
        blockchain,
        SUM(amount_usd) AS trading_volume
      FROM sol_hops
      WHERE rn = 1
      GROUP BY 1
    ),
    evm_hops AS (
      SELECT
        blockchain,
        amount_usd,
        ROW_NUMBER() OVER (PARTITION BY blockchain, tx_hash, taker ORDER BY amount_usd DESC) AS rn
      FROM dex.trades
      WHERE TIME_RANGE
        AND (${evmFilter})
        AND amount_usd IS NOT NULL
        AND amount_usd < 10000000
        AND token_sold_address NOT IN (${blacklisted.toString()})
        AND token_bought_address NOT IN (${blacklisted.toString()})
    ),
    evm AS (
      SELECT
        blockchain,
        SUM(amount_usd) AS trading_volume
      FROM evm_hops
      WHERE rn = 1
      GROUP BY 1
    ),
    -- BSC router transactions with no dex.trades row (RFQ makers, Ondo GM mint/redeem,
    -- pools with non-standard swap events) are still swaps when the sender sends one token or BNB
    -- and receives a different one. Bridge sends, deposits and prediction-market buys return no
    -- different token and are skipped. Native BNB counts as WBNB so a wrap is not a swap.
    -- Router transactions that emit LiFiGenericSwapCompleted at LI.FI's diamond or OrderRecord at
    -- LiquidMesh's router are left out: aggregators/lifi and aggregators/liquidmesh already count them.
    bsc_routed_txs AS (
      SELECT DISTINCT tx_hash
      FROM bnb.logs
      WHERE TIME_RANGE
        AND tx_to = ${chainConfig[CHAIN.BSC].address}
        AND (
          (contract_address = ${LifiDiamonds[CHAIN.BSC].id} AND topic0 = 0x38eee76fd911eabac79da7af16053e809be0e12c8637f156e77e1af309b99537)
          OR (contract_address = ${LIQUIDMESH_ROUTER} AND topic0 = ${LIQUIDMESH_ORDER_RECORD})
        )
    ),
    bsc_dex_txs AS (
      SELECT DISTINCT tx_hash
      FROM dex.trades
      WHERE TIME_RANGE
        AND blockchain = 'bnb'
        AND tx_to = ${chainConfig[CHAIN.BSC].address}
    ),
    bsc_transfers AS (
      SELECT
        tx_hash,
        tx_from,
        "from" AS sender,
        "to" AS receiver,
        IF(contract_address = 0x0000000000000000000000000000000000000000, ${ADDRESSES.bsc.WBNB}, contract_address) AS token,
        amount_usd
      FROM tokens_bnb.transfers
      WHERE TIME_RANGE
        AND tx_to = ${chainConfig[CHAIN.BSC].address}
        AND tx_hash NOT IN (SELECT tx_hash FROM bsc_dex_txs)
        AND tx_hash NOT IN (SELECT tx_hash FROM bsc_routed_txs)
    ),
    bsc_router_txs AS (
      SELECT
        tx_hash,
        ARRAY_AGG(DISTINCT token) FILTER (WHERE sender = tx_from) AS sent_tokens,
        ARRAY_AGG(DISTINCT token) FILTER (WHERE receiver = tx_from) AS received_tokens,
        MAX(amount_usd) FILTER (WHERE sender = tx_from) AS sent_usd,
        MAX(amount_usd) FILTER (WHERE receiver = tx_from) AS received_usd,
        BOOL_OR(token IN (${blacklisted.toString()})) AS has_blacklisted
      FROM bsc_transfers
      GROUP BY 1
    ),
    bsc_router_swaps AS (
      SELECT
        'bnb' AS blockchain,
        -- the smaller priced side, or the one side that is priced
        COALESCE(SUM(COALESCE(LEAST(sent_usd, received_usd), sent_usd, received_usd)), 0) AS trading_volume
      FROM bsc_router_txs
      WHERE sent_tokens IS NOT NULL
        AND received_tokens IS NOT NULL
        AND CARDINALITY(ARRAY_EXCEPT(received_tokens, sent_tokens)) > 0
        AND NOT has_blacklisted
        AND COALESCE(LEAST(sent_usd, received_usd), sent_usd, received_usd) < 10000000
    ),
    total AS (
      SELECT
        blockchain,
        trading_volume
      FROM sol
      UNION ALL
      SELECT
        blockchain,
        trading_volume
      FROM evm
      UNION ALL
      SELECT
        blockchain,
        trading_volume
      FROM bsc_router_swaps
    )
    SELECT
      blockchain,
      SUM(trading_volume) AS volume_24h
    FROM total
    GROUP BY 1
  `;
  return queryDuneSql(options, sql_query);
};

const fetch = async (options: FetchOptions): Promise<FetchResult> => {
  const results = options.preFetchedResults || [];
  const chainData = results.find((item: any) => item.blockchain === chainConfig[options.chain].duneChain);

  return {
    dailyVolume: chainData ? chainData.volume_24h : 0,
  };
};

const adapter: SimpleAdapter = {
  version: 1,
  dependencies: [Dependencies.DUNE],
  fetch,
  adapter: chainConfig,
  prefetch,
  isExpensiveAdapter: true,
  doublecounted: true, // on BSC most router swaps are routed through LiquidMesh or LI.FI, which count them too
};

export default adapter;