import { CHAIN } from '../../helpers/chains';
import { Dependencies, FetchOptions, SimpleAdapter } from '../../adapters/types';
import { queryAllium } from '../../helpers/allium'

async function fetch(options: FetchOptions) {
  const [row] = await queryAllium(`
    SELECT
      (SELECT COALESCE(SUM(usd_amount), 0) FROM solana.dex.trades
        WHERE project = 'saber'
          AND block_timestamp >= TO_TIMESTAMP_NTZ(${options.startTimestamp})
          AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp})) AS volume,
      EXISTS (SELECT 1 FROM solana.dex.trades
        WHERE block_timestamp >= TO_TIMESTAMP_NTZ(${options.endTimestamp})
          AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp + 3600})) AS indexed
  `)
  if (!row?.indexed) throw new Error(`saber: Allium has not indexed Solana trades after ${options.endTimestamp} yet`)

  return { dailyVolume: Number(row.volume) }
}

const adapter : SimpleAdapter = {
  // v1: solana.dex.trades loads 1-2.5h behind the chain, so hourly runs would fail the indexed check nearly every hour
  version: 1,
  fetch,
  chains: [CHAIN.SOLANA],
  start: "2021-05-28",
  dependencies: [Dependencies.ALLIUM],
  isExpensiveAdapter: true
}

export default adapter
