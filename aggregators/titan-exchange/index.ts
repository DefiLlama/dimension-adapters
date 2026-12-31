import { CHAIN } from "../../helpers/chains";
import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { queryDuneSql } from "../../helpers/dune";

const TITAN_PROGRAM = "T1TANpTeScyeqVzzgNViGDNrkQ6qHz9KrSBS4aNXvGT";

const fetch = async (options: FetchOptions) => {
  const tenHoursAgo = Date.now() - 10 * 60 * 60 * 1000;
  if (options.toTimestamp * 1000 > tenHoursAgo) {
    throw new Error("End timestamp is less than 10 hours ago, skipping due to dune indexing delay");
  }

  // dex_solana.trades has one row per pool hop. A Titan swap instruction that chains hops (X -> SOL -> USDC)
  // would be counted once per hop, so each instruction is valued once, on the mint its first hop sells:
  // hops selling that mint are summed (split legs in full), the later hops of the route are left out.
  const data = await queryDuneSql(
    options,
    `
    WITH hops AS (
      SELECT tx_id, outer_instruction_index, inner_instruction_index, token_sold_mint_address, amount_usd
      FROM dex_solana.trades
      WHERE TIME_RANGE
        AND trade_source = '${TITAN_PROGRAM}'
    ),
    entry AS (
      SELECT tx_id, outer_instruction_index, min_by(token_sold_mint_address, inner_instruction_index) AS entry_mint
      FROM hops
      GROUP BY 1, 2
    )
    SELECT SUM(h.amount_usd) AS volume
    FROM hops h
    JOIN entry e
      ON e.tx_id = h.tx_id
      AND e.outer_instruction_index = h.outer_instruction_index
      AND e.entry_mint = h.token_sold_mint_address
  `,
  );

  const row = data[0];
  if (!row || row.volume == null) throw new Error(`Dune query failed: ${JSON.stringify(data)}`);
  return { dailyVolume: row.volume };
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  start: "2025-09-18",
  chains: [CHAIN.SOLANA],
  dependencies: [Dependencies.DUNE],
  isExpensiveAdapter: true,
  methodology: {
    Volume:
      "USD volume of swaps routed through Titan Exchange on Solana, sourced from dex_solana.trades where trade_source is the Titan program. Each swap instruction is counted once, on the token it starts from: split legs are counted in full and the later hops of a multi-hop route are left out.",
  },
};

export default adapter;
