import { Dependencies, FetchOptions } from "../adapters/types"
import { queryAllium } from "./allium"
import { CHAIN } from "./chains"


export function alliumSolanaDexExport(dex_id: string, protocol: string, start: string, deadFrom?: string) {
  const fetch = async (options: FetchOptions) => {
    const query = `
      SELECT
        SUM(usd_amount) as dailyvolume
      FROM (
        SELECT
          usd_amount,
          COUNT(DISTINCT token_sold_mint) OVER (PARTITION BY txn_id, pool) AS swap_directions_in_tx
        FROM solana.dex.trades
        WHERE project = '${dex_id}'
          AND protocol = '${protocol}'
          AND block_timestamp >= TO_TIMESTAMP_NTZ('${options.startTimestamp}')
          AND block_timestamp < TO_TIMESTAMP_NTZ('${options.endTimestamp}')
      )
      WHERE swap_directions_in_tx = 1
      `
    const data = await queryAllium(query)
    return {
      dailyVolume: data[0]?.dailyvolume ?? 0
    }
  }

  return {
    version: 2,
    pullHourly: true,
    fetch,
    chains: [CHAIN.SOLANA],
    start,
    ...(deadFrom ? { deadFrom } : {}),
    dependencies: [Dependencies.ALLIUM],
  }
}