import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { queryDuneSql } from "../helpers/dune";
import { assertDuneSolanaIndexed } from "../helpers/duneSolanaDex";
import { PASCAL_START_DATE, assertPascalActivity, pascalActivityCte, pascalFillsCte } from "../helpers/pascal";

// One trade instruction = one fill (taker and maker together), counted once: https://docs.pascal.trade/#reading-onchain-data
const fetch = async (options: FetchOptions) => {
  assertDuneSolanaIndexed(options)

  const rows: { program_ixs: number | null, fills: number | null, volume_usd: number | null, notional_usd: number | null }[] = await queryDuneSql(options, `
    WITH ${pascalActivityCte}, ${pascalFillsCte}
    SELECT
      (SELECT program_ixs FROM activity) AS program_ixs,
      count(*) AS fills,
      sum(CAST(size AS DOUBLE) * price) / 1e6 AS volume_usd, -- cash: contracts x fill price
      sum(CAST(size AS DOUBLE)) AS notional_usd               -- each contract pays out $1
    FROM trades
  `)
  if (!rows?.length) throw new Error(`pascal: no result row from Dune for ${options.dateString}`)
  assertPascalActivity(rows[0].program_ixs, options.dateString)

  // The program was active in the window, so a window without fills is a genuine zero.
  return {
    dailyVolume: Number(rows[0].volume_usd ?? 0),
    dailyNotionalVolume: Number(rows[0].notional_usd ?? 0),
  }
}

const adapter: SimpleAdapter = {
  version: 1, // Dune query, run once per day
  fetch,
  chains: [CHAIN.SOLANA],
  start: PASCAL_START_DATE, // private beta launch; earlier fills were internal pre-launch testing
  dependencies: [Dependencies.DUNE],
  isExpensiveAdapter: true,
  methodology: {
    Volume: "Cash traded on Pascal prediction markets: contracts filled times the fill price in USDC, counting each fill once, read from the trades Pascal commits to its Solana program.",
    NotionalVolume: "Contracts filled on Pascal prediction markets valued at their $1 payout, counting each fill once, read from the trades Pascal commits to its Solana program.",
  },
}

export default adapter
