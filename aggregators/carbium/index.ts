import { CHAIN } from "../../helpers/chains";
import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { queryAllium } from "../../helpers/allium";
import { timeFilter } from "../../helpers/alliumSolanaEvents";

// The Carbium Router is the on-chain program every trade built by Carbium's quote API calls at the top level; it then
// calls each venue in the route. solana.dex.trades tags every decoded venue hop it calls with outer_program_id = the router.
// Program id: https://carbium.sh/skill/quote.md. Sample trade: 3hGYCSPKouXsvF6iN1VHikb7rmzvMAGNHxVvcFyVCTjCHqtD4dJmHkf9w1FpsHDZe978Uw7NdxYn95ejRGLceZc4
// (outer instruction 5 is the router, which calls an Orca Whirlpool).
const CARBIUM_ROUTERS = [
  "cqXpiki8fwAWY72xtzqPLmstzf3MZ4kjJBhRatZrWMs",
  // Earlier router program, used 2026-05-13 to 2026-11-23. Sample trade: 294jM3pAKxduN2hadqGwDNVET41Kef3dSRbm8CXT6BFvGbgadBwMzz6vvq11ANGCdQUi2AkRm3vYM7VM75W3RDnd
  "cq1TZMvSCh1YEFoN3qu1sbFVFuHD8JUBNuPAm4krgZQ",
].map((id) => `'${id}'`).join(", ");

// Volume farming: wallets that trade one token pair back and forth through the router many times a day with flows that
// net out (USDC<>USDT, SOL<>USDT, JLP<>USDC churn at about -1 bp a trade). Such a wallet's whole day is left out.
const ROUND_TRIP_MIN_TRADES = 10;
const ROUND_TRIP_MIN_BALANCE = 0.8;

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
      SELECT txn_id, instruction_index AS oi, inner_instruction_index AS ii, signer,
             token_sold_mint AS sold, token_bought_mint AS bought, usd_amount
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
      SELECT txn_id, instruction_index AS oi, inner_instruction_index AS ii, parent_tx_signer AS signer
      FROM solana.raw.inner_instructions
      WHERE ${timeFilter(options)}
        AND program_id = '${CARBIUM_XMM}'
        AND parent_instruction_program_id IN (${CARBIUM_ROUTERS})
        AND parent_tx_success
        AND data_hex_first2 = '2e'
        AND parent_tx_signer NOT IN (SELECT signer FROM xmm_operators)
    ),
    xmm AS (
      SELECT f.txn_id, f.oi, f.ii, f.signer, t.mint AS sold, NULL AS bought, t.usd_amount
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
    routes AS (
      SELECT txn_id, oi, ANY_VALUE(signer) AS signer, MIN_BY(sold, ii) AS entry_mint, MAX_BY(bought, ii) AS exit_mint
      FROM hops
      GROUP BY 1, 2
    ),
    trades AS (
      SELECT r.txn_id, r.oi, r.signer, r.entry_mint, r.exit_mint, SUM(h.usd_amount) AS volume
      FROM hops h
      JOIN routes r ON r.txn_id = h.txn_id AND r.oi = h.oi AND r.entry_mint = h.sold
      GROUP BY 1, 2, 3, 4, 5
    ),
    pair_flows AS (
      SELECT signer, LEAST(entry_mint, exit_mint) AS mint_a, GREATEST(entry_mint, exit_mint) AS mint_b, COUNT(*) AS n,
             SUM(IFF(entry_mint < exit_mint, volume, 0)) AS a_to_b, SUM(IFF(entry_mint > exit_mint, volume, 0)) AS b_to_a
      FROM trades
      WHERE entry_mint <> exit_mint
      GROUP BY 1, 2, 3
    ),
    round_trippers AS (
      SELECT DISTINCT signer
      FROM pair_flows
      WHERE n >= ${ROUND_TRIP_MIN_TRADES}
        AND LEAST(a_to_b, b_to_a) >= ${ROUND_TRIP_MIN_BALANCE} * GREATEST(a_to_b, b_to_a)
    )
    SELECT k.indexed, t.trades, t.volume
    FROM checks k, (
      SELECT COUNT(*) AS trades, SUM(volume) AS volume
      FROM trades
      WHERE signer NOT IN (SELECT signer FROM round_trippers)
    ) t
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
      "Includes the router's trades filled on Carbium xMM, Carbium's own market making pool, except trades by the wallets that run that pool. " +
      "Excludes, for the day, wallets that trade the same token pair back and forth through the router many times with flows that net out (volume farming). Hops on other venues Allium does not decode and tokens with no USD price are not counted, so it can sit slightly under the router's full volume.",
  },
};

export default adapter;
