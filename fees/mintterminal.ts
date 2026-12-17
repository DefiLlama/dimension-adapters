import ADDRESSES from "../helpers/coreAssets.json";
import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { queryAllium } from "../helpers/allium";
import { timeFilter } from "../helpers/alliumSolanaEvents";

const PROGRAM = "cbVU2Yavor2XCxK8bnXoLjd1Lw11JngQAnkKjTu9PL3";
// fee account of BuyTokens/SellTokens (account 4): takes 1% of the SOL side of every bonding-curve trade
const TREASURY = "Ewwmy48PQRgeYZmJFsYBw6TCuJKFAaMiFMsWujT6Gpjb";

// Anchor instruction discriminators: sha256("global:buy_tokens")[0..8] and sha256("global:sell_tokens")[0..8].
const BUY_DISCRIMINATOR = "bd15e685f7026e2a";
const SELL_DISCRIMINATOR = "72f2190c3e7e5c02";

const BONDING_CURVE_FEES = "Bonding Curve Trading Fees";

// Sell fees are debited from the curve account without a transfer instruction, so the treasury's balance change is read
// only on transactions that actually invoke buyTokens/sellTokens without unrelated SOL transfers to TREASURY.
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

  const dailyFees = options.createBalances();
  dailyFees.add(ADDRESSES.solana.SOL, row.fee_lamports, BONDING_CURVE_FEES);

  return {
    dailyFees,
    dailyUserFees: dailyFees.clone(),
  };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.SOLANA],
  start: "2026-11-28",
  dependencies: [Dependencies.ALLIUM],
  isExpensiveAdapter: true,
  skipBreakdownValidation: true, // creator/referral/cashback payouts are unmemo'd plain SOL transfers, so no revenue split yet
  methodology: {
    Fees: "1% fee on the SOL side of every buy and sell on MintTerminal bonding curves, initially collected by the MintTerminal treasury wallet on user-signed buyTokens/sellTokens transactions (excluding graduation transactions and transactions with unrelated SOL transfers to the treasury). Claimable creator (20%), referral (30%), and trader cashback (10%) payouts currently execute as unmemo'd plain SOL transfers from the same wallet used for gas and graduation costs, so revenue and supply-side splits are omitted pending on-chain payout tagging.",
    UserFees: "Traders pay the 1% bonding-curve trading fee (eligible traders may later claim 10% cashback of the fee via off-chain attributed payouts).",
  },
  breakdownMethodology: {
    Fees: {
      [BONDING_CURVE_FEES]: "1% of the SOL paid in on buys and paid out on sells on MintTerminal bonding curves.",
    },
    UserFees: {
      [BONDING_CURVE_FEES]: "1% of the SOL paid in on buys and paid out on sells on MintTerminal bonding curves.",
    },
  },
};
export default adapter;
