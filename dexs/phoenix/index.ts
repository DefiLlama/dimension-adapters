import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { queryAllium } from "../../helpers/allium";

const fetch = async (options: FetchOptions) => {
  const data = await queryAllium(`
    WITH fills AS (
      SELECT
        pool,
        usd_amount,
        usd_sold_amount IS NULL OR usd_bought_amount IS NULL AS has_unpriced_leg,
        ROUND(GREATEST(token_sold_amount / NULLIF(token_bought_amount, 0), token_bought_amount / NULLIF(token_sold_amount, 0)), 9) AS price
      FROM solana.dex.trades
      WHERE project = 'phoenix'
        AND block_timestamp >= TO_TIMESTAMP_NTZ('${options.startTimestamp}')
        AND block_timestamp < TO_TIMESTAMP_NTZ('${options.endTimestamp}')
    ),
    markets AS (
      SELECT
        SUM(usd_amount) AS usd,
        COUNT(*) AS fills,
        COUNT(DISTINCT price) AS prices,
        BOOLOR_AGG(has_unpriced_leg) AS has_unpriced_leg
      FROM fills
      GROUP BY pool
    )
    SELECT COALESCE(SUM(usd), 0) AS daily_volume
    FROM markets
    WHERE NOT (has_unpriced_leg AND prices = 1 AND fills > 1)
  `);

  return {
    dailyVolume: data[0].daily_volume,
  };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.SOLANA],
  start: '2023-02-27',
  dependencies: [Dependencies.ALLIUM],
  isExpensiveAdapter: true,
  methodology: {
    Volume: "Trading volume from Phoenix orderbook fills on Solana, sourced from Allium's solana.dex.trades. Markets where every fill in the period is at one price against a token with no market price are excluded as wash trading.",
  },
};

export default adapter;
