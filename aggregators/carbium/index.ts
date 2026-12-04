import { CHAIN } from "../../helpers/chains";
import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { queryDuneSql } from "../../helpers/dune";

// The Carbium Router is the on-chain program every trade built by Carbium's quote API calls at the top level; it then
// calls each venue in the route. dex_solana.trades tags every decoded venue hop it calls with trade_source = the router.
// Program id: https://carbium.sh/skill/quote.md. Sample trade: 3hGYCSPKouXsvF6iN1VHikb7rmzvMAGNHxVvcFyVCTjCHqtD4dJmHkf9w1FpsHDZe978Uw7NdxYn95ejRGLceZc4
// (outer instruction 5 is the router, which calls an Orca Whirlpool).
const CARBIUM_ROUTER = "cqXpiki8fwAWY72xtzqPLmstzf3MZ4kjJBhRatZrWMs";

// Carbium xMM is not in dex_solana.trades, so the router's hops on it are read from the raw tables: an xMM fill
// instruction (first data byte 0x2e, the only one the router calls) under the router, valued at the token transfer
// right after it, which is the token sold into the pool. If dex_solana.trades ever decodes xMM, its rows are left out
// there (project_main_id, the venue's program), so an xMM hop is still counted once, from this read. Sample trade: wHPePDrSaZo1KPUe6ihe9E1vEoGZQsaSH1P8uEKALn5gm9BB9Nwm3ptc2MxVVFdJ7jRGziy6Sk11osfwdoeNyHt
const CARBIUM_XMM = "xmm9LkUX7yWLoMNEpeGwxtVF8BZjJsNUih5bqx1in1Z";

// One trade is one router instruction (tx_id, outer_instruction_index). A route can split a hop across several pools and
// chain several hops, so a trade is valued once, at the token it starts from: the hops that sell the mint its first hop
// sells are summed (split legs in full), and the later hops of the route are left out.
const fetch = async (options: FetchOptions) => {
  const tenHoursAgo = Date.now() - 10 * 60 * 60 * 1000;
  if (options.toTimestamp * 1000 > tenHoursAgo) {
    throw new Error("End timestamp is less than 10 hours ago, skipping due to dune indexing delay");
  }

  const data = await queryDuneSql(
    options,
    `
    WITH decoded AS (
      SELECT tx_id, outer_instruction_index AS oi, inner_instruction_index AS ii, token_sold_mint_address AS sold, amount_usd
      FROM dex_solana.trades
      WHERE TIME_RANGE
        AND trade_source = '${CARBIUM_ROUTER}'
        AND project_main_id IS DISTINCT FROM '${CARBIUM_XMM}'
    ),
    xmm_fills AS (
      SELECT tx_id, outer_instruction_index AS oi, inner_instruction_index AS ii
      FROM solana.instruction_calls
      WHERE TIME_RANGE
        AND executing_account = '${CARBIUM_XMM}'
        AND outer_executing_account = '${CARBIUM_ROUTER}'
        AND is_inner = true
        AND tx_success = true
        AND bytearray_substring(data, 1, 1) = 0x2e
    ),
    xmm AS (
      SELECT f.tx_id, f.oi, f.ii, t.token_mint_address AS sold, t.amount_usd
      FROM xmm_fills f
      JOIN tokens_solana.transfers t
        ON t.tx_id = f.tx_id
        AND t.outer_instruction_index = f.oi
        AND t.inner_instruction_index = f.ii + 1
      WHERE t.block_time >= from_unixtime(${options.startTimestamp})
        AND t.block_time < from_unixtime(${options.endTimestamp})
    ),
    hops AS (
      SELECT * FROM decoded
      UNION ALL
      SELECT * FROM xmm
    ),
    entry AS (
      SELECT tx_id, oi, min_by(sold, ii) AS mint
      FROM hops
      GROUP BY 1, 2
    ),
    trades AS (
      SELECT h.tx_id, h.oi, SUM(h.amount_usd) AS volume
      FROM hops h
      JOIN entry e ON e.tx_id = h.tx_id AND e.oi = h.oi AND e.mint = h.sold
      GROUP BY 1, 2
    )
    SELECT COUNT(*) AS trades, SUM(volume) AS volume
    FROM trades
  `,
  );

  // One row always comes back. A day with no router trade is a real 0 (the router has quiet days; the 10-hour wait
  // above covers Dune's indexing lag). Trades that come back with no USD value at all throw.
  const row = data[0];
  if (!row || row.trades == null) throw new Error(`Dune query failed: ${JSON.stringify(data)}`);
  if (row.trades > 0 && row.volume == null) throw new Error(`Carbium Router trades with no USD value: ${JSON.stringify(row)}`);
  return { dailyVolume: row.volume ?? 0 };
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  // The day of the router's first trade in dex_solana.trades.
  start: "2026-06-21",
  chains: [CHAIN.SOLANA],
  dependencies: [Dependencies.DUNE],
  isExpensiveAdapter: true,
  methodology: {
    Volume:
      "USD value of trades routed through the Carbium Router on Solana, each counted once at the token it starts from. " +
      "Includes the router's trades filled on Carbium xMM, Carbium's own market making pool. Hops on other venues Dune does not decode and tokens with no USD price are not counted, so it can sit slightly under the router's full volume.",
  },
};

export default adapter;
