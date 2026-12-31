import ADDRESSES from '../../helpers/coreAssets.json';
import { Dependencies, FetchOptions, SimpleAdapter } from '../../adapters/types';
import { queryAllium } from '../../helpers/allium';
import { CHAIN } from '../../helpers/chains';
import { SOLANA_FLAT_TRANSFER_LAMPORTS } from '../../helpers/solana';
import { FEE_WALLETS } from '../../fees/pepeboost';

const FEE_WALLET_LIST = FEE_WALLETS.map((w) => `'${w}'`).join(', ');

const fetch = async (options: FetchOptions) => {
  const timeRange = (alias: string) =>
    `${alias}.block_timestamp >= TO_TIMESTAMP_NTZ(${options.startTimestamp}) AND ${alias}.block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp})`;

  // Bot trades are swaps in transactions that pay SOL (or USDC on USDC-quoted trades) to a PepeBoost fee wallet.
  // dex.trades is hop-level: keep only the last hop of each top-level instruction.
  const [row] = await queryAllium(`
    WITH fee_txs AS (
      SELECT DISTINCT tr.txn_id
      FROM solana.assets.transfers tr
      WHERE ${timeRange('tr')}
        AND tr.to_address IN (${FEE_WALLET_LIST})
        AND ((tr.transfer_type = 'sol_transfer' AND tr.raw_amount NOT IN (${SOLANA_FLAT_TRANSFER_LAMPORTS})) OR tr.mint = '${ADDRESSES.solana.USDC}')
        AND tr.signer NOT IN (${FEE_WALLET_LIST})
    ),
    bot_trades AS (
      SELECT t.usd_amount
      FROM solana.dex.trades t
      JOIN fee_txs f ON t.txn_id = f.txn_id
      WHERE ${timeRange('t')}
        AND t.sender_address NOT IN (${FEE_WALLET_LIST})
      QUALIFY ROW_NUMBER() OVER (
        PARTITION BY t.txn_id, t.instruction_index
        ORDER BY COALESCE(t.inner_instruction_index, -1) DESC
      ) = 1
    ),
    totals AS (
      SELECT COUNT(*) AS trades, SUM(usd_amount) AS volume
      FROM bot_trades
    )
    -- Allium loads both tables in block order (dex.trades in hourly batches, ~1-2.5h behind the chain),
    -- so rows just past the window end mean the window is complete
    SELECT t.trades, t.volume,
      EXISTS (SELECT 1 FROM solana.dex.trades
        WHERE block_timestamp >= TO_TIMESTAMP_NTZ(${options.endTimestamp})
          AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp + 900}))
      AND EXISTS (SELECT 1 FROM solana.assets.transfers
        WHERE block_timestamp >= TO_TIMESTAMP_NTZ(${options.endTimestamp})
          AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp + 900})) AS indexed
    FROM totals t
  `);
  if (!row) throw new Error(`No PepeBoost volume row for ${options.startTimestamp}-${options.endTimestamp}`);
  if (!row.indexed) throw new Error(`pepeboost: Allium has not indexed Solana past ${new Date(options.endTimestamp * 1e3).toISOString()} yet`);

  return { dailyVolume: Number(row.trades) > 0 ? row.volume : 0 };
};

const adapter: SimpleAdapter = {
  // v1: one full-day Allium query per day. Hourly slices ran minutes after each hour closed, before Allium had
  // indexed past it (dex.trades loads ~1-2.5h behind), so every hourly run threw the lag check; a daily run fails only 2-3 times
  version: 1,
  dependencies: [Dependencies.ALLIUM],
  fetch,
  chains: [CHAIN.SOLANA],
  start: '2024-01-06',
  methodology: {
    Volume: 'USD volume of swaps executed through the PepeBoost trading bot on Solana, identified by the PepeBoost fee payment in the same transaction; swaps made elsewhere that only send its fee wallets a tiny flat SOL amount are excluded.',
  },
  isExpensiveAdapter: true,
  doublecounted: true,
};

export default adapter;
