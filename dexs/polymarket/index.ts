import ADDRESSES from '../../helpers/coreAssets.json'
import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { queryDuneSql } from "../../helpers/dune";

// Stored history before this date includes legacy AMM (FPMM) volume from a Dune join that no longer exists, so those days
// can't be refilled. Later FPMM trades are dust sells on dead pools (2026-12-09: 22B outcome tokens for $1.4k), not counted.
const LEGACY_AMM_CUTOFF = '2025-04-08'

const fetch = async (options: FetchOptions) => {
  if (options.dateString < LEGACY_AMM_CUTOFF)
    throw new Error(`polymarket: days before ${LEGACY_AMM_CUTOFF} include legacy AMM volume and can no longer be refilled, see the comment above LEGACY_AMM_CUTOFF`)

  // https://dune.com/queries/4172945
  const data: any[] = await queryDuneSql(options, `
    SELECT
        SUM(volume_usd) AS total_volume_usd,
        SUM(notional_volume) AS total_notional_volume
    FROM (
        SELECT
            SUM(
                CASE
                    WHEN side = 0 THEN makerAmountFilled
                    WHEN side = 1 THEN takerAmountFilled
                END
            ) / 1e6 AS volume_usd,
            SUM(
                CASE
                    WHEN side = 0 THEN takerAmountFilled
                    WHEN side = 1 THEN makerAmountFilled
                END
            ) / 1e6 AS notional_volume
        FROM
            polymarket_v2_polygon.ctfexchange_evt_orderfilled a --includes both ctf and negrisk
        WHERE
            a.evt_block_number > 85050371
            AND evt_block_time >= from_unixtime(${options.startTimestamp})
            AND evt_block_time < from_unixtime(${options.endTimestamp})

        UNION ALL
        
        SELECT
            SUM(CASE
                    WHEN makerAssetId = 0 THEN makerAmountFilled
                    WHEN takerAssetId = 0 THEN takerAmountFilled
                END) / 1e6 as volume_usd,
            SUM(CASE
                    WHEN makerAssetId = 0 THEN takerAmountFilled
                    WHEN takerAssetId = 0 THEN makerAmountFilled
                END) / 1e6 as notional_volume
        FROM polymarket_polygon.NegRiskCtfExchange_evt_OrderFilled b
        where b.evt_block_number > 50505492
            and evt_block_time >= from_unixtime(${options.startTimestamp})
            and evt_block_time < from_unixtime(${options.endTimestamp})

        UNION ALL

        SELECT
            SUM(CASE
                    WHEN makerAssetId = 0 THEN makerAmountFilled
                    WHEN takerAssetId = 0 THEN takerAmountFilled
                END) / 1e6 as volume_usd,
            SUM(CASE
                    WHEN makerAssetId = 0 THEN takerAmountFilled
                    WHEN takerAssetId = 0 THEN makerAmountFilled
                END) / 1e6 as notional_volume
        FROM polymarket_polygon.CTFExchange_evt_OrderFilled a
        where a.evt_block_number > 33605403
            and evt_block_time >= from_unixtime(${options.startTimestamp})
            and evt_block_time < from_unixtime(${options.endTimestamp})
    ) as combined_volumes
  `);

  options.api.log(data);

  const dailyVolume = options.createBalances();
  const dailyNotionalVolume = options.createBalances();

  // Polymarket emits two OrderFilled events per trade (maker + taker), so summing them directly double-counts volume. Dividing by 2 converts this into true one-sided volume. This also normalizes swaps and merge/split fills, where maker and taker amounts can differ but still represent the same underlying trade, preventing inflated totals

  dailyVolume.addUSDValue(data[0].total_volume_usd / 2);
  dailyNotionalVolume.addUSDValue(data[0].total_notional_volume/2);

  return { dailyVolume, dailyNotionalVolume }
}

const adapters: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.POLYGON],
  dependencies: [Dependencies.DUNE],
  start: '2020-09-30',
  isExpensiveAdapter: true,
}

export default adapters
