import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { assertIndexed, indexerWindow, queryClickhouse } from "../../helpers/indexer";
import { POLYMARKET_FILLS_FILTER } from "../../helpers/polymarket";

// Stored history before this date includes legacy AMM (FPMM) volume from a Dune join that no longer exists, so those days
// can't be refilled. Later FPMM trades are dust sells on dead pools (2026-12-09: 22B outcome tokens for $1.4k), not counted.
const LEGACY_AMM_CUTOFF = '2025-04-08'

const fetch = async (options: FetchOptions) => {
  if (options.dateString < LEGACY_AMM_CUTOFF)
    throw new Error(`polymarket: days before ${LEGACY_AMM_CUTOFF} include legacy AMM volume and can no longer be refilled, see the comment above LEGACY_AMM_CUTOFF`)

  // The first data word is makerAssetId (CTF v1) or side (later exchanges): 0 means the maker pays collateral
  await assertIndexed(options, 'logs')
  const [row] = await queryClickhouse<any>(`
    WITH
      substring(data, 3, 64) = repeat('0', 64) AS maker_pays_collateral,
      reinterpretAsUInt256(reverse(unhex(substring(data, 131, 64)))) AS maker_amount,
      reinterpretAsUInt256(reverse(unhex(substring(data, 195, 64)))) AS taker_amount
    SELECT
      toString(sum(if(maker_pays_collateral, maker_amount, taker_amount))) AS total_volume,
      toString(sum(if(maker_pays_collateral, taker_amount, maker_amount))) AS total_notional_volume
    FROM evm_indexer.logs
    WHERE chain = ${options.api.chainId} AND ${indexerWindow(options)} AND ${POLYMARKET_FILLS_FILTER}
  `);

  if (!Number(row?.total_volume))
    throw new Error(`polymarket: no fills up to ${new Date(options.endTimestamp * 1000).toISOString()}`)

  const dailyVolume = options.createBalances();
  const dailyNotionalVolume = options.createBalances();

  // Polymarket emits two OrderFilled events per trade (maker + taker), so summing them directly double-counts volume. Dividing by 2 converts this into true one-sided volume. This also normalizes swaps and merge/split fills, where maker and taker amounts can differ but still represent the same underlying trade, preventing inflated totals
  dailyVolume.addUSDValue(Number(row.total_volume) / 1e6 / 2);
  dailyNotionalVolume.addUSDValue(Number(row.total_notional_volume) / 1e6 / 2);

  return { dailyVolume, dailyNotionalVolume }
}

const adapters: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.POLYGON],
  start: '2020-09-30',
}

export default adapters
