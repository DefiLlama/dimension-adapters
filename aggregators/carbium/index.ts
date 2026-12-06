import { CHAIN } from "../../helpers/chains";
import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { queryAllium } from "../../helpers/allium";
import { timeFilter } from "../../helpers/alliumSolanaEvents";

// The Carbium Router is the on-chain program every trade built by Carbium's quote API calls at the top level; it then
// calls each venue in the route. solana.dex.trades tags every decoded venue hop it calls with outer_program_id = the router.
// Program id: https://carbium.sh/skill/quote.md. Sample trade: 3hGYCSPKouXsvF6iN1VHikb7rmzvMAGNHxVvcFyVCTjCHqtD4dJmHkf9w1FpsHDZe978Uw7NdxYn95ejRGLceZc4
// (outer instruction 5 is the router, which calls an Orca Whirlpool).
// The router has had two program ids: the current one, and the one before it (first trade 2026-05-13, last 2026-11-23).
const CARBIUM_ROUTERS = "'cqXpiki8fwAWY72xtzqPLmstzf3MZ4kjJBhRatZrWMs', 'cq1TZMvSCh1YEFoN3qu1sbFVFuHD8JUBNuPAm4krgZQ'";

// Carbium's own market making pool, not decoded in solana.dex.trades. The router's fills on it (swap_base_input) are valued
// at the transfer right after, the token sold into the pool. Fills signed by a wallet that runs xMM (any call but a swap or
// ping) are self-trading. IDL: https://xmm.carbium.sh/xmm.json. Sample fill: wHPePDrSaZo1KPUe6ihe9E1vEoGZQsaSH1P8uEKALn5gm9BB9Nwm3ptc2MxVVFdJ7jRGziy6Sk11osfwdoeNyHt
const CARBIUM_XMM = "xmm9LkUX7yWLoMNEpeGwxtVF8BZjJsNUih5bqx1in1Z";
const XMM_FIRST_DAY = "2026-11-04";

const xmmOperatorCalls = (table: string, options: FetchOptions) => `
  SELECT parent_tx_signer AS signer
  FROM solana.raw.${table}
  WHERE block_timestamp >= '${XMM_FIRST_DAY}'
    AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp})
    AND program_id = '${CARBIUM_XMM}'
    AND parent_tx_success
    AND data_hex_first2 NOT IN ('00', '06', '2e', '2f')`;

// One trade is one router instruction (txn_id, instruction_index). A route can split a hop across several pools and
// chain several hops, so a trade is valued once, at the token it starts from: the hops that sell the mint its first hop
// sells are summed (split legs in full), and the later hops of the route are left out.
const fetch = async (options: FetchOptions) => {
  const [row] = await queryAllium(`
    WITH checks AS (
      SELECT EXISTS (SELECT 1 FROM solana.dex.trades
        WHERE block_timestamp >= TO_TIMESTAMP_NTZ(${options.endTimestamp})
          AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp + 900})) AS indexed
    ),
    decoded AS (
      SELECT txn_id, instruction_index AS oi, inner_instruction_index AS ii, token_sold_mint AS sold, usd_amount
      FROM solana.dex.trades
      WHERE ${timeFilter(options)}
        AND outer_program_id IN (${CARBIUM_ROUTERS})
        AND program_id <> '${CARBIUM_XMM}'
    ),
    xmm_operators AS (
      ${xmmOperatorCalls("instructions", options)}
      UNION
      ${xmmOperatorCalls("inner_instructions", options)}
    ),
    xmm_fills AS (
      SELECT txn_id, instruction_index AS oi, inner_instruction_index AS ii
      FROM solana.raw.inner_instructions
      WHERE ${timeFilter(options)}
        AND program_id = '${CARBIUM_XMM}'
        AND parent_instruction_program_id IN (${CARBIUM_ROUTERS})
        AND parent_tx_success
        AND data_hex_first2 = '2e'
        AND parent_tx_signer NOT IN (SELECT signer FROM xmm_operators)
    ),
    xmm AS (
      SELECT f.txn_id, f.oi, f.ii, t.mint AS sold, t.usd_amount
      FROM xmm_fills f
      JOIN solana.assets.transfers t
        ON t.txn_id = f.txn_id
        AND t.instruction_index = f.oi
        AND t.inner_instruction_index = f.ii + 1
      WHERE ${timeFilter(options, "t.")}
    ),
    hops AS (
      SELECT * FROM decoded
      UNION ALL
      SELECT * FROM xmm
    ),
    entry AS (
      SELECT txn_id, oi, MIN_BY(sold, ii) AS mint
      FROM hops
      GROUP BY 1, 2
    ),
    trades AS (
      SELECT h.txn_id, h.oi, SUM(h.usd_amount) AS volume
      FROM hops h
      JOIN entry e ON e.txn_id = h.txn_id AND e.oi = h.oi AND e.mint = h.sold
      GROUP BY 1, 2
    )
    SELECT k.indexed, t.trades, t.volume
    FROM checks k, (SELECT COUNT(*) AS trades, SUM(volume) AS volume FROM trades) t
  `);

  // A day with no router trade is a real 0 (the router has quiet days). Trades that come back with no USD value at all throw.
  if (!row) throw new Error("carbium: empty Allium response");
  if (!row.indexed) throw new Error(`carbium: Allium has not indexed Solana past ${new Date(options.endTimestamp * 1e3).toISOString()} yet`);
  if (row.trades > 0 && row.volume == null) throw new Error(`Carbium Router trades with no USD value: ${JSON.stringify(row)}`);
  return { dailyVolume: row.volume ?? 0 };
};

const adapter: SimpleAdapter = {
  // v1: solana.dex.trades loads ~1-2.5h behind, so hourly runs right after each hour would fail the indexing check
  version: 1,
  fetch,
  // The day of the router's first trade.
  start: "2026-05-13",
  chains: [CHAIN.SOLANA],
  dependencies: [Dependencies.ALLIUM],
  isExpensiveAdapter: true,
  methodology: {
    Volume:
      "USD value of trades routed through the Carbium Router on Solana, each counted once at the token it starts from. " +
      "Includes the router's trades filled on Carbium xMM, Carbium's own market making pool, except trades by the wallets that run that pool. Hops on other venues Allium does not decode and tokens with no USD price are not counted, so it can sit slightly under the router's full volume.",
  },
};

export default adapter;
