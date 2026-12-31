import ADDRESSES from "../helpers/coreAssets.json";
import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { queryAllium } from "../helpers/allium";
import { timeFilter } from "../helpers/alliumSolanaEvents";
import { METRIC } from "../helpers/metrics";

const PROGRAM = "cbVU2Yavor2XCxK8bnXoLjd1Lw11JngQAnkKjTu9PL3";
// fee account of BuyTokens/SellTokens (account 4): takes 1% of the SOL side of every bonding-curve trade
const TREASURY = "Ewwmy48PQRgeYZmJFsYBw6TCuJKFAaMiFMsWujT6Gpjb";
const FEE_TO_VOLUME = 100;
// creator share of the trading fee, per the MintTerminal team (claimed off-chain)
const CREATOR_SHARE = 0.2;

const BONDING_CURVE_FEES = "Bonding Curve Trading Fees";
const BONDING_CURVE_FEES_TO_TREASURY = "Bonding Curve Trading Fees To Treasury";

// Sell fees are debited from the curve account without a transfer instruction, so the treasury's balance change is read instead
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
  dailyVolume.add(ADDRESSES.solana.SOL, row.fee_lamports * FEE_TO_VOLUME);

  const dailyFees = options.createBalances();
  dailyFees.add(ADDRESSES.solana.SOL, row.fee_lamports, BONDING_CURVE_FEES);
  const dailyRevenue = dailyFees.clone(1 - CREATOR_SHARE, BONDING_CURVE_FEES_TO_TREASURY);

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailySupplySideRevenue: dailyFees.clone(CREATOR_SHARE, METRIC.CREATOR_FEES),
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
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
    Volume: "SOL traded on MintTerminal bonding curves (buys and sells), derived from the 1% trading fee.",
    Fees: "1% fee on the SOL side of every buy and sell on MintTerminal bonding curves.",
    UserFees: "Traders pay the full 1% bonding-curve trading fee.",
    SupplySideRevenue: "20% of bonding-curve trading fees, claimable by token creators.",
    Revenue: "Bonding-curve trading fees minus the 20% creator share. Referral (30%) and trader cashback (10%) payouts are not deducted because referrals are attributed off-chain.",
    ProtocolRevenue: "Bonding-curve trading fees minus the 20% creator share, kept by the MintTerminal treasury. Referral (30%) and trader cashback (10%) payouts are not deducted.",
  },
  breakdownMethodology: {
    Fees: {
      [BONDING_CURVE_FEES]: "1% of the SOL paid in on buys and paid out on sells on MintTerminal bonding curves.",
    },
    UserFees: {
      [BONDING_CURVE_FEES]: "1% of the SOL paid in on buys and paid out on sells on MintTerminal bonding curves.",
    },
    SupplySideRevenue: {
      [METRIC.CREATOR_FEES]: "20% of bonding-curve trading fees, claimable by the token's creator.",
    },
    Revenue: {
      [BONDING_CURVE_FEES_TO_TREASURY]: "Bonding-curve trading fees minus the creator share, kept by the MintTerminal treasury.",
    },
    ProtocolRevenue: {
      [BONDING_CURVE_FEES_TO_TREASURY]: "Bonding-curve trading fees minus the creator share, kept by the MintTerminal treasury.",
    },
  },
};

export default adapter;
