import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { queryAllium } from "../../helpers/allium";
import { CHAIN } from "../../helpers/chains";
import { POLYMARKET_FILLS_FILTER } from "../../helpers/polymarket";

// Stored history before this date includes legacy AMM (FPMM) volume from a Dune join that no longer exists, so those days
// can't be refilled. Later FPMM trades are dust sells on dead pools (2026-12-09: 22B outcome tokens for $1.4k), not counted.
const LEGACY_AMM_CUTOFF = '2025-04-08'

const AMOUNT_FORMAT = 'X'.repeat(30)

const fetch = async (options: FetchOptions) => {
  if (options.dateString < LEGACY_AMM_CUTOFF)
    throw new Error(`polymarket: days before ${LEGACY_AMM_CUTOFF} include legacy AMM volume and can no longer be refilled, see the comment above LEGACY_AMM_CUTOFF`)

  // The first data word is makerAssetId (CTF v1) or side (later exchanges): 0 means the maker pays collateral
  const [row] = await queryAllium(`
    WITH fills AS (
      SELECT
        SUBSTR(data, 3, 64) = REPEAT('0', 64) AS maker_pays_collateral,
        TO_NUMBER(SUBSTR(data, 165, 30), '${AMOUNT_FORMAT}') AS maker_amount,
        TO_NUMBER(SUBSTR(data, 229, 30), '${AMOUNT_FORMAT}') AS taker_amount
      FROM polygon.raw.logs
      WHERE ${POLYMARKET_FILLS_FILTER}
        AND block_timestamp >= TO_TIMESTAMP_NTZ(${options.startTimestamp})
        AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp})
    )
    SELECT
      SUM(IFF(maker_pays_collateral, maker_amount, taker_amount)) / 1e6 AS total_volume_usd,
      SUM(IFF(maker_pays_collateral, taker_amount, maker_amount)) / 1e6 AS total_notional_volume,
      EXISTS (
        SELECT 1 FROM polygon.raw.logs
        WHERE block_timestamp >= TO_TIMESTAMP_NTZ(${options.endTimestamp})
          AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp + 3600})
      ) AS is_indexed
    FROM fills
  `);

  if (!row?.is_indexed || !row.total_volume_usd)
    throw new Error(`polymarket: Allium has no complete Polygon logs up to ${new Date(options.endTimestamp * 1000).toISOString()}`)

  const dailyVolume = options.createBalances();
  const dailyNotionalVolume = options.createBalances();

  // Polymarket emits two OrderFilled events per trade (maker + taker), so summing them directly double-counts volume. Dividing by 2 converts this into true one-sided volume. This also normalizes swaps and merge/split fills, where maker and taker amounts can differ but still represent the same underlying trade, preventing inflated totals
  dailyVolume.addUSDValue(row.total_volume_usd / 2);
  dailyNotionalVolume.addUSDValue(row.total_notional_volume / 2);

  return { dailyVolume, dailyNotionalVolume }
}

const adapters: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.POLYGON],
  dependencies: [Dependencies.ALLIUM],
  start: '2020-09-30',
}

export default adapters
