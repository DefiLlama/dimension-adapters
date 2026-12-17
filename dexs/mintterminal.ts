import ADDRESSES from "../helpers/coreAssets.json";
import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { queryAllium } from "../helpers/allium";
import { timeFilter } from "../helpers/alliumSolanaEvents";

const PROGRAM = "cbVU2Yavor2XCxK8bnXoLjd1Lw11JngQAnkKjTu9PL3";
// Fee account of buyTokens/sellTokens (account 4): takes 1% of the SOL side of every bonding-curve trade.
const TREASURY = "Ewwmy48PQRgeYZmJFsYBw6TCuJKFAaMiFMsWujT6Gpjb";

// Bonding-curve fees are exactly 1% (100 bps) of the SOL side of every trade.
const FEE_MULTIPLIER = 100n;

// The program does not emit Anchor trade events, so volume is derived from the exact 1% SOL fee
// collected by TREASURY on user-signed buyTokens/sellTokens calls (graduate is signed by TREASURY and excluded).
const fetch = async (options: FetchOptions) => {
  const [row] = await queryAllium(`
    SELECT
      COALESCE(SUM(post_balances[ARRAY_POSITION('${TREASURY}'::VARIANT, keys)]::NUMBER
        - pre_balances[ARRAY_POSITION('${TREASURY}'::VARIANT, keys)]::NUMBER), 0) AS fee_lamports,
      EXISTS (SELECT 1 FROM solana.assets.transfers
        WHERE block_timestamp >= TO_TIMESTAMP_NTZ(${options.endTimestamp}) AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp + 900})) AS indexed
    FROM (
      SELECT signer, pre_balances, post_balances, TRANSFORM(account_keys, k -> k:pubkey) AS keys
      FROM solana.raw.transactions
      WHERE ${timeFilter(options)}
        AND success
        AND ARRAY_CONTAINS('${PROGRAM}'::VARIANT, TRANSFORM(account_keys, k -> k:pubkey))
        AND ARRAY_CONTAINS('${TREASURY}'::VARIANT, TRANSFORM(account_keys, k -> k:pubkey))
    )
    WHERE signer <> '${TREASURY}'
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
    Volume: "SOL-denominated trading volume on MintTerminal bonding curves (buys and sells), derived from the immutable 1% SOL trading fee collected by the treasury on user-signed trades. Excludes post-graduation DEX trading and graduation transactions.",
  },
};

export default adapter;
