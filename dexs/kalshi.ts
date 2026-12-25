import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { queryDuneSql } from "../helpers/dune";

const PUBLICATION_DELAY = 12 * 60 * 60

async function fetch(options: FetchOptions) {
  // const data = await fetchURL(`https://kalshi-public-docs.s3.amazonaws.com/reporting/market_data_${options.dateString}.json`)
  // Kalshi report days run midnight to midnight US Eastern (04:00 or 05:00
  // UTC), so report day D is the one that overlaps UTC day D the most.
  // Kalshi publishes report day D around 07:30 UTC on D+1.
  if (options.endTimestamp > Date.now() / 1e3 - PUBLICATION_DELAY)
    throw new Error(`kalshi report for ${options.dateString} is not published yet`)
  const dateString = options.dateString
  
  const query = `
  WITH trade_report_agg AS (
    SELECT 
      SUM(price * contracts_traded / 100) AS cash_volume
    FROM kalshi.trade_report
    WHERE date = '${dateString}'
  ),
  market_report_agg AS (
    SELECT 
      SUM(CASE WHEN status = 'active' THEN open_interest ELSE 0 END) AS open_interest,
      SUM(daily_volume) AS notional_volume
    FROM kalshi.market_report 
    WHERE date = '${dateString}'
  )
  SELECT 
    tr.cash_volume,
    mr.open_interest,
    mr.notional_volume
  FROM trade_report_agg tr
  CROSS JOIN market_report_agg mr
  `
  const data: {
    cash_volume: string | null,
    open_interest: string | null,
    notional_volume: string | null,
  }[] = await queryDuneSql(options, query)

  if (!data?.length || data[0].cash_volume == null) {
    throw new Error(`no rows in kalshi.trade_report on dune for ${dateString} yet`)
  }
  if (data[0].open_interest == null || data[0].notional_volume == null) {
    throw new Error(`no rows in kalshi.market_report on dune for ${dateString} yet`)
  }

  const dailyVolume = Number(data[0].cash_volume)
  const openInterestAtEnd = Number(data[0].open_interest)
  const dailyNotionalVolume = Number(data[0].notional_volume)

  return { dailyVolume, openInterestAtEnd, dailyNotionalVolume }
}

const adapter: SimpleAdapter = {
  fetch,
  chains: [CHAIN.OFF_CHAIN],
  start: '2021-06-30',
  dependencies: [Dependencies.DUNE],
  isExpensiveAdapter: true,
}

export default adapter;
