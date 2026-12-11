import ADDRESSES from "../helpers/coreAssets.json";
import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { queryAllium } from "../helpers/allium";
import { CHAIN } from "../helpers/chains";

// FastSwap gas sponsor, fee payer of every user swap: https://solscan.io/account/BfqNGQKywcncTntV56gxS2midJmGmQLRwyqxNrQwLXEG
const SPONSOR = "BfqNGQKywcncTntV56gxS2midJmGmQLRwyqxNrQwLXEG";
const USDC = ADDRESSES.solana.USDC;
const USDT = ADDRESSES.solana.USDT;

const fetch = async (options: FetchOptions) => {
  const [row] = await queryAllium(`
    WITH swaps AS (
      SELECT GREATEST(
        SUM(IFF(token_sold_mint = '${USDC}', token_sold_amount_raw, 0)),
        SUM(IFF(token_bought_mint = '${USDC}', token_bought_amount_raw, 0))
      ) AS usdc_raw
      FROM solana.dex.trades
      WHERE block_timestamp >= TO_TIMESTAMP_NTZ(${options.startTimestamp})
        AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp})
        AND signer = '${SPONSOR}'
      GROUP BY txn_id
      -- USDT deposits are auto-converted to USDC: the tx sells USDT without buying it
      HAVING NOT (BOOLOR_AGG(token_sold_mint = '${USDT}') AND NOT BOOLOR_AGG(token_bought_mint = '${USDT}'))
    )
    SELECT COALESCE(SUM(usdc_raw), 0) AS usdc_raw,
      EXISTS (SELECT 1 FROM solana.dex.trades
        WHERE block_timestamp >= TO_TIMESTAMP_NTZ(${options.endTimestamp})
          AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp + 900})) AS indexed
    FROM swaps
  `);
  if (!row.indexed) throw new Error(`fastswap: Allium has not indexed Solana past ${new Date(options.endTimestamp * 1e3).toISOString()} yet`);

  const dailyVolume = options.createBalances();
  dailyVolume.add(USDC, row.usdc_raw);
  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  // v1: solana.dex.trades loads 1-2.5h behind the chain, so hourly runs would fail the readiness check nearly every hour
  version: 1,
  fetch,
  chains: [CHAIN.SOLANA],
  start: "2026-10-11",
  dependencies: [Dependencies.ALLIUM],
  isExpensiveAdapter: true,
  doublecounted: true,
  methodology: {
    Volume: "Value of Solana swaps made through the FastSwap app (routed via Jupiter), counted once per swap at its USDC side; excludes cross-chain trades routed through Relay and USDT deposit conversions.",
  },
};

export default adapter;
