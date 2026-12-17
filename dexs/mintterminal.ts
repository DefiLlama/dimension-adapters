import ADDRESSES from "../helpers/coreAssets.json";
import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { queryAllium } from "../helpers/allium";
import { timeFilter } from "../helpers/alliumSolanaEvents";

const PROGRAM = "cbVU2Yavor2XCxK8bnXoLjd1Lw11JngQAnkKjTu9PL3";
// Fee account of buyTokens/sellTokens (account 4): takes 1% of the SOL side of every bonding-curve trade.
const TREASURY = "Ewwmy48PQRgeYZmJFsYBw6TCuJKFAaMiFMsWujT6Gpjb";

// Anchor instruction discriminators: sha256("global:buy_tokens")[0..8] and sha256("global:sell_tokens")[0..8].
const BUY_DISCRIMINATOR = "bd15e685f7026e2a";
const SELL_DISCRIMINATOR = "72f2190c3e7e5c02";

// Bonding-curve fees are exactly 1% (100 bps) of the SOL side of every trade.
const FEE_MULTIPLIER = 100n;

// The program does not emit Anchor trade events and sellTokens debits the curve without a transfer instruction,
// so volume is derived from the 1% SOL fee collected by TREASURY on transactions that actually invoke
// buyTokens/sellTokens, excluding transactions with any non-MintTerminal SOL transfer to TREASURY.
const fetch = async (options: FetchOptions) => {
  const [row] = await queryAllium(`
    WITH trade_txns AS (
      SELECT DISTINCT txn_id
      FROM solana.raw.instructions
      WHERE ${timeFilter(options)}
        AND parent_tx_success
        AND program_id = '${PROGRAM}'
        AND data_hex_first16 IN ('${BUY_DISCRIMINATOR}', '${SELL_DISCRIMINATOR}')
    ),
    extra_treasury_transfers AS (
      SELECT DISTINCT txn_id
      FROM solana.assets.transfers
      WHERE ${timeFilter(options)}
        AND mint = '${ADDRESSES.solana.SOL}'
        AND to_address = '${TREASURY}'
        AND COALESCE(outer_program_id, '') <> '${PROGRAM}'
    )
    SELECT
      COALESCE(SUM(post_balances[ARRAY_POSITION('${TREASURY}'::VARIANT, keys)]::NUMBER
        - pre_balances[ARRAY_POSITION('${TREASURY}'::VARIANT, keys)]::NUMBER), 0) AS fee_lamports,
      EXISTS (SELECT 1 FROM solana.assets.transfers
        WHERE block_timestamp >= TO_TIMESTAMP_NTZ(${options.endTimestamp}) AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp + 900})) AS indexed
    FROM (
      SELECT tx.signer, tx.pre_balances, tx.post_balances, TRANSFORM(tx.account_keys, k -> k:pubkey) AS keys
      FROM solana.raw.transactions tx
      JOIN trade_txns t ON t.txn_id = tx.txn_id
      LEFT JOIN extra_treasury_transfers e ON e.txn_id = tx.txn_id
      WHERE tx.block_timestamp >= TO_TIMESTAMP_NTZ(${options.startTimestamp})
        AND tx.block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp})
        AND tx.success
        AND tx.signer <> '${TREASURY}'
        AND e.txn_id IS NULL
        AND ARRAY_CONTAINS('${TREASURY}'::VARIANT, TRANSFORM(tx.account_keys, k -> k:pubkey))
    )
  `);
  if (!row?.indexed)
    throw new Error(`mintterminal: Allium has not indexed Solana past ${new Date(options.endTimestamp * 1e3).toISOString()} yet`);

  const dailyVolume = options.createBalances();
  dailyVolume.add(ADDRESSES.solana.SOL, BigInt(row.fee_lamports ?? 0) * FEE_MULTIPLIER);

  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.SOLANA],
  start: "2026-11-28",
  dependencies: [Dependencies.ALLIUM],
  isExpensiveAdapter: true,
  methodology: {
    Volume: "SOL-denominated trading volume on MintTerminal bonding curves (buys and sells), derived from the immutable 1% SOL trading fee collected by the treasury on user-signed buyTokens/sellTokens transactions (excluding transactions with unrelated SOL transfers to the treasury). Excludes post-graduation DEX trading and graduation transactions.",
  },
};

export default adapter;
