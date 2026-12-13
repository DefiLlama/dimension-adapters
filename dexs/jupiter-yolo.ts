import { Dependencies, FetchOptions, SimpleAdapter } from '../adapters/types'
import { CHAIN } from '../helpers/chains'
import { queryAllium } from '../helpers/allium'
import { assertYoloGuards, JUPUSD, YOLO_KIND, YOLO_START, yoloEventsCte, yoloGuardsCte } from '../helpers/jupiter-yolo'

const LABELS = {
  profitFees: 'Profit Fees',
  profitFeesToJupiter: 'Profit Fees To Jupiter',
}

// Fees are taken by the YOLO program yoLovHV5eT4DNPMG2Bu1NLmq8nVygEAPrNT1Rx6vWFA (renamed 1000x) and held in its fee
// balance, separate from the house bankroll. They are the fee entries (YOLO_KIND.fee in helpers/jupiter-yolo.ts) of the
// program's AccrueFee ledger events, in JupUSD: the win fee and the close fee of each close or liquidation,
// https://docs.jup.ag/user-docs/trade/1000x/profit-and-fees.md.
// Kept onchain instead of Jupiter's stats API (subproduct "yolo"): these events match the API to the dollar.
const fetch = async (options: FetchOptions) => {
  const { startTimestamp: start, endTimestamp: end } = options
  const [row] = await queryAllium(`
    WITH ${yoloEventsCte(start, end)}, ${yoloGuardsCte(start, end)}
    SELECT g.unknown_events, g.ingested, t.volume, t.fees
    FROM yolo_guards g
    LEFT JOIN (
      SELECT
        TO_VARCHAR(COALESCE(SUM(CASE WHEN kind IN ('${YOLO_KIND.open}', '${YOLO_KIND.close}') THEN notional END), 0)::NUMBER(38, 0)) AS volume,
        TO_VARCHAR(COALESCE(SUM(CASE WHEN kind = '${YOLO_KIND.fee}' THEN amount END), 0)::NUMBER(38, 0)) AS fees
      FROM yolo_events
    ) t ON TRUE
  `)
  assertYoloGuards(row, end)

  const dailyVolume = options.createBalances()
  const dailyFees = options.createBalances()

  dailyVolume.add(JUPUSD, row.volume)
  dailyFees.add(JUPUSD, row.fees, LABELS.profitFees)

  const dailyRevenue = dailyFees.clone(1, LABELS.profitFeesToJupiter)

  return {
    //dailyVolume,
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
  }
}

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.SOLANA],
  start: YOLO_START,
  dependencies: [Dependencies.ALLIUM],
  methodology: {
    //Volume: 'Notional (margin times leverage) of every position opened and every position closed by its owner. Liquidations are not counted.',
    Fees: "Win fees taken from the profit of winning trades and close fees charged on every close and liquidation. The house bankroll's trading profit is not counted.",
    Revenue: 'All win and close fees, kept by Jupiter. There are no liquidity providers.',
    ProtocolRevenue: 'All win and close fees, kept by Jupiter. Not used for JUP buybacks.',
  },
  breakdownMethodology: {
    Fees: {
      [LABELS.profitFees]: 'Win fees on winning trades and close fees on every close and liquidation.',
    },
    Revenue: {
      [LABELS.profitFeesToJupiter]: 'All win and close fees, kept by Jupiter.',
    },
    ProtocolRevenue: {
      [LABELS.profitFeesToJupiter]: 'All win and close fees, kept by Jupiter.',
    },
  },
}

export default adapter
