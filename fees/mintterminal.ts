import ADDRESSES from "../helpers/coreAssets.json";
import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { queryAllium } from "../helpers/allium";
import { timeFilter } from "../helpers/alliumSolanaEvents";

const PROGRAM = "cbVU2Yavor2XCxK8bnXoLjd1Lw11JngQAnkKjTu9PL3";
// fee account of BuyTokens/SellTokens (account 4): takes 1% of the SOL side of every bonding-curve trade
const TREASURY = "Ewwmy48PQRgeYZmJFsYBw6TCuJKFAaMiFMsWujT6Gpjb";

const BONDING_CURVE_FEES = "Bonding Curve Trading Fees";

// Sell fees are debited from the curve account without a transfer instruction, so the treasury's balance change is read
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

  const dailyFees = options.createBalances();
  dailyFees.add(ADDRESSES.solana.SOL, row.fee_lamports, BONDING_CURVE_FEES);

  return {
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue: dailyFees.clone(),
    dailyProtocolRevenue: dailyFees.clone(),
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
  methodology: {
    Fees: "1% fee on the SOL side of every buy and sell on MintTerminal bonding curves, paid to the MintTerminal treasury.",
    UserFees: "Traders pay the full 1% bonding-curve trading fee.",
    Revenue: "The whole trading fee goes to the MintTerminal treasury.",
    ProtocolRevenue: "The whole trading fee goes to the MintTerminal treasury.",
  },
  breakdownMethodology: {
    Fees: {
      [BONDING_CURVE_FEES]: "1% of the SOL paid in on buys and paid out on sells on MintTerminal bonding curves.",
    },
    UserFees: {
      [BONDING_CURVE_FEES]: "1% of the SOL paid in on buys and paid out on sells on MintTerminal bonding curves.",
    },
    Revenue: {
      [BONDING_CURVE_FEES]: "Bonding-curve trading fees kept by the MintTerminal treasury.",
    },
    ProtocolRevenue: {
      [BONDING_CURVE_FEES]: "Bonding-curve trading fees kept by the MintTerminal treasury.",
    },
  },
};

export default adapter;
