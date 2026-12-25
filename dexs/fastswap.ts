import ADDRESSES from "../helpers/coreAssets.json";
import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { queryAllium } from "../helpers/allium";
import { CHAIN } from "../helpers/chains";

// FastSwap gas sponsor, fee payer of every user swap: https://solscan.io/account/BfqNGQKywcncTntV56gxS2midJmGmQLRwyqxNrQwLXEG
const SPONSOR = "BfqNGQKywcncTntV56gxS2midJmGmQLRwyqxNrQwLXEG";
// Owner of the Relay Depository USDC account on Solana (the same vault as in dexs/fomo)
const RELAY_VAULT = "7uTT8Xi5RWXzy7h9XL244GRgEycDYDhLjr3ZyNdXi8pZ";
const USDC = ADDRESSES.solana.USDC;
const USDT = ADDRESSES.solana.USDT;

const fetch = async (options: FetchOptions) => {
  const timeRange = `block_timestamp >= TO_TIMESTAMP_NTZ(${options.startTimestamp}) AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp})`;

  const [row] = await queryAllium(`
    -- 1. Solana swaps, one value per transaction at its USDC side
    WITH swaps AS (
      SELECT GREATEST(
        SUM(IFF(token_sold_mint = '${USDC}', token_sold_amount_raw, 0)),
        SUM(IFF(token_bought_mint = '${USDC}', token_bought_amount_raw, 0))
      ) / 1e6 AS usd
      FROM solana.dex.trades
      WHERE ${timeRange}
        AND signer = '${SPONSOR}'
      GROUP BY txn_id
      -- USDT deposits are auto-converted to USDC: the tx sells USDT without buying it
      HAVING NOT (BOOLOR_AGG(token_sold_mint = '${USDT}') AND NOT BOOLOR_AGG(token_bought_mint = '${USDT}'))
    ),

    -- USDC moved in transactions FastSwap sponsors (signer is the fee payer)
    sponsored AS (
      SELECT txn_id, from_address, to_address, usd_amount
      FROM solana.assets.transfers
      WHERE ${timeRange}
        AND mint = '${USDC}'
        AND signer = '${SPONSOR}'
        AND transfer_type = 'spl_token_transfer'
    ),

    -- 2. Cross-chain buys: sponsored USDC deposits into the Relay vault
    cross_buys AS (
      SELECT usd_amount AS usd FROM sponsored WHERE to_address = '${RELAY_VAULT}'
    ),

    -- 3. Cross-chain sells: USDC paid by Relay solvers to FastSwap user wallets.
    --    Solvers approximated as wallets that withdrew USDC from the Relay vault in the window (as in dexs/fomo).
    --    Users are wallets paying the sponsor (network cost) or the Relay vault; other senders are AMM pools.
    users AS (
      SELECT DISTINCT from_address AS wallet FROM sponsored
      WHERE to_address IN ('${SPONSOR}', '${RELAY_VAULT}')
        AND from_address NOT IN ('${SPONSOR}', '${RELAY_VAULT}')
    ),
    solvers AS (
      SELECT DISTINCT to_address AS wallet
      FROM solana.assets.transfers
      WHERE ${timeRange}
        AND mint = '${USDC}'
        AND from_address = '${RELAY_VAULT}'
        AND transfer_type = 'spl_token_transfer'
    ),
    cross_sells AS (
      SELECT t.usd_amount AS usd
      FROM solana.assets.transfers t
      JOIN users u ON t.to_address = u.wallet
      JOIN solvers s ON t.from_address = s.wallet
      WHERE ${timeRange}
        AND t.mint = '${USDC}'
        AND t.transfer_type = 'spl_token_transfer'
        AND t.signer <> '${SPONSOR}'
    ),

    trades AS (
      SELECT usd FROM swaps
      UNION ALL SELECT usd FROM cross_buys
      UNION ALL SELECT usd FROM cross_sells
    )
    SELECT COALESCE(SUM(usd), 0) AS usd,
      EXISTS (SELECT 1 FROM solana.dex.trades
        WHERE block_timestamp >= TO_TIMESTAMP_NTZ(${options.endTimestamp})
          AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp + 900})) AS indexed
    FROM trades
  `);
  if (!row.indexed) throw new Error(`fastswap: Allium has not indexed Solana past ${new Date(options.endTimestamp * 1e3).toISOString()} yet`);

  const dailyVolume = options.createBalances();
  dailyVolume.addUSDValue(Number(row.usd));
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
    Volume:
      "USD volume of spot trades made through the FastSwap app, measured on Solana where user balances are held. " +
      "Includes Solana swaps (routed via Jupiter, counted once per swap at the USDC side) and trades of coins on other chains executed via Relay " +
      "(buys as sponsored USDC deposits into the Relay depository, sells as USDC fills from Relay solvers to FastSwap user wallets). " +
      "Each trade is counted once regardless of the coin's chain. Also includes deposits from and withdrawals to other chains made through Relay, " +
      "which look the same as trades on Solana. Excludes USDT deposit conversions.",
  },
};

export default adapter;
