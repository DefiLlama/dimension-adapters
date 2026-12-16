import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { queryDuneSql } from "../../helpers/dune";
import { assertDuneSolanaIndexed } from "../../helpers/duneSolanaDex";
import { METRIC } from "../../helpers/metrics";

// Huma programs on Solana: https://docs.huma.finance/ecosystem-resources/smart-contracts
const HUMA_PERMISSIONLESS = "HumaXepHnjaRCpjYTokxY4UtaJcmx41prQ8cxGmFC5fn";
const HUMA_INSTITUTIONAL = "EVQ4s1b6N1vmWFDv8PRNc77kufBP8HcrSNWXQAhRsJq9";

// sha256("event:ModeAssetsRefreshedEvent")[:8]
const MODE_ASSETS_REFRESHED_HEX = "d20b16142313504a";
// sha256("event:LenderFundsInstantlyWithdrawnEvent")[:8]
const INSTANT_WITHDRAW_HEX = "46eebaa386c8f0b4";
// sha256("event:IncomeDistributedEvent")[:8]
const INCOME_DISTRIBUTED_HEX = "4e4f7b1264f45a73";

// Closed Huma Institutional pools (2024-10-31..2025-09-30) funded solely by direct
// institutional lenders (no Huma 2.0 strategy wallet deposits), so their 95% lender
// share (`remaining`) is not reflected in Huma 2.0 ModeAssetsRefreshedEvent.
// All later pools are funded by Huma 2.0 strategy wallets and their lender share is
// already counted via ModeAssetsRefreshedEvent.
const DIRECT_INSTITUTIONAL_POOL_HEX = [
  "561e59712e2c9c7862e050406f1cae8a71898e01b7743e4dd5995dcd227b7456", // Arf Pool (6oAuPDYheeDBrmRgY5z1iXvmFwbmtpEGdGBtMCWgAHwb)
  "1110abb63431bd52282df1abb0a4b3937a9b37d5f1ec176bb58ea4f3d2a880fc", // Arf 3 month Pool (29cg8D8hKeNxcN4ujoP2hTNB3eDFgYkzYEKggrJqDAsd)
  "1fb37b1e0bab6b80cd9eee1aa28ae08b62d8bdaba3ee01bd661d8714af99532c", // Arf 3 month Pool II (38kNbzrKqpkTvRvjAx8HywTaJwtxDDsFQ3fKCLYdXCPM)
  "cf378ba4acd1fe49edda0e92d626b6b1562f4abf51562b3e4ec91526601443e0", // Arf 6 month Pool II (EwtX42imnenYjLn84RmQ2rSo8TFuRs7E9s4E2ZqVdaFq)
  "2951148692f043ea12f0f1590c1d6bb3c42fd0141bb795044bd243fb8f6f1d2b", // Arf 3 month Pool III (3nHRZ5aTYCtAVZiox6hxebvVMy5HSxrjwUaAsKRUs86E)
  "35d6f79f40b7d55ae7ec93c964d3397c199fdf40a7c8e5cd986548ead99e0e8d", // Arf 6 month Pool III (4dAj7hHg3x9dKXdsAfhfGcGw1XgjGbd6Euzgrujmqnvx)
];

const directPoolSqlList = DIRECT_INSTITUTIONAL_POOL_HEX.map((h) => `from_hex('${h}')`).join(", ");

// ModeAssetsRefreshedEvent after 8-byte discriminator (Borsh LE):
//   [8:40]  mode_config (pubkey)
//   [40:48] yield_bps (f64)
//   [48:56] old_assets_refreshed_at (u64)
//   [56:72] old_assets (u128) — or u64 in legacy 72-byte events
//   [72:88] new_assets (u128) — or u64 at [64:72] in legacy events
//
// LenderFundsInstantlyWithdrawnEvent (104 bytes, Borsh LE):
//   [8:40]  mode_config (pubkey), [40:72] lender (pubkey),
//   [72:80] shares (u64), [80:88] assets (u64), [88:96] fee (u64),
//   [96:104] strategy_liquidity_withdrawn (u64)
//
// IncomeDistributedEvent (152 bytes, Borsh LE, 6-decimal USDC across all pools):
//   [8:40]  pool (pubkey), [40:56] protocol_income (u128),
//   [56:72] pool_owner_income (u128), [72:88] ea_income (u128),
//   [88:104] remaining (u128), [104:152] cumulative accrued incomes (3 x u128)
// Dune varbinary_substring is 1-indexed.

const assetDeltaUsd = `
  CASE
    WHEN varbinary_length(event_data) >= 88 THEN (
      CAST(varbinary_to_uint256(varbinary_reverse(varbinary_substring(event_data, 73, 16))) AS DOUBLE)
      - CAST(varbinary_to_uint256(varbinary_reverse(varbinary_substring(event_data, 57, 16))) AS DOUBLE)
    ) / 1e6
    WHEN varbinary_length(event_data) >= 72 THEN (
      CAST(varbinary_to_bigint(varbinary_reverse(varbinary_substring(event_data, 65, 8))) AS DOUBLE)
      - CAST(varbinary_to_bigint(varbinary_reverse(varbinary_substring(event_data, 57, 8))) AS DOUBLE)
    ) / 1e6
    ELSE 0
  END
`;

const fetch = async (options: FetchOptions) => {
  assertDuneSolanaIndexed(options);

  // Deduplicate by tx_id before unnesting log_messages: solana.instruction_calls repeats
  // the full transaction log array on every instruction call in multi-call transactions.
  const data: any[] = await queryDuneSql(options, `
    WITH txs AS (
      SELECT
        ic.tx_id,
        BOOL_OR(ic.executing_account = '${HUMA_PERMISSIONLESS}') AS has_permissionless,
        BOOL_OR(ic.executing_account = '${HUMA_INSTITUTIONAL}') AS has_institutional,
        ARBITRARY(ic.log_messages) AS log_messages
      FROM solana.instruction_calls ic
      WHERE ic.executing_account IN ('${HUMA_PERMISSIONLESS}', '${HUMA_INSTITUTIONAL}')
        AND TIME_RANGE
        AND ic.tx_success = true
      GROUP BY ic.tx_id
    ),
    raw AS (
      SELECT
        t.has_permissionless,
        t.has_institutional,
        -- Trino arrays are 1-indexed; [3] = base64 payload of 'Program data: <b64>'
        try(from_base64(split(log_msg.logs, ' ')[3])) AS event_data
      FROM txs t
      CROSS JOIN UNNEST(t.log_messages) WITH ORDINALITY AS log_msg(logs, idx)
      WHERE log_msg.logs LIKE 'Program data:%'
    )
    SELECT
      COALESCE(SUM(CASE
        WHEN has_permissionless
          AND varbinary_substring(event_data, 1, 8) = from_hex('${MODE_ASSETS_REFRESHED_HEX}')
          AND varbinary_length(event_data) >= 72
        THEN ${assetDeltaUsd}
        ELSE 0
      END), 0) AS lp_yield_usd,
      COALESCE(SUM(CASE
        WHEN has_permissionless
          AND varbinary_substring(event_data, 1, 8) = from_hex('${INSTANT_WITHDRAW_HEX}')
          AND varbinary_length(event_data) >= 96
        THEN CAST(varbinary_to_bigint(varbinary_reverse(varbinary_substring(event_data, 89, 8))) AS DOUBLE) / 1e6
        ELSE 0
      END), 0) AS instant_withdraw_fee_usd,
      COALESCE(SUM(CASE
        WHEN has_institutional
          AND varbinary_substring(event_data, 1, 8) = from_hex('${INCOME_DISTRIBUTED_HEX}')
          AND varbinary_length(event_data) >= 104
        THEN CAST(varbinary_to_uint256(varbinary_reverse(varbinary_substring(event_data, 41, 16))) AS DOUBLE) / 1e6
        ELSE 0
      END), 0) AS institutional_protocol_fee_usd,
      COALESCE(SUM(CASE
        WHEN has_institutional
          AND varbinary_substring(event_data, 1, 8) = from_hex('${INCOME_DISTRIBUTED_HEX}')
          AND varbinary_length(event_data) >= 104
          AND varbinary_substring(event_data, 9, 32) IN (${directPoolSqlList})
        THEN CAST(varbinary_to_uint256(varbinary_reverse(varbinary_substring(event_data, 89, 16))) AS DOUBLE) / 1e6
        ELSE 0
      END), 0) AS direct_institutional_lender_yield_usd
    FROM raw
    WHERE event_data IS NOT NULL
  `);

  if (!data.length) {
    throw new Error("Empty Dune response for huma-finance-v2");
  }

  const lpYield = Number(data[0].lp_yield_usd);
  const instantWithdrawFee = Number(data[0].instant_withdraw_fee_usd);
  const institutionalProtocolFee = Number(data[0].institutional_protocol_fee_usd);
  const directInstitutionalLenderYield = Number(data[0].direct_institutional_lender_yield_usd);

  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  dailyFees.addUSDValue(lpYield, METRIC.ASSETS_YIELDS);
  dailyFees.addUSDValue(institutionalProtocolFee + directInstitutionalLenderYield, "Institutional Borrow Interest");
  dailyFees.addUSDValue(instantWithdrawFee, METRIC.DEPOSIT_WITHDRAW_FEES);

  dailySupplySideRevenue.addUSDValue(lpYield, METRIC.ASSETS_YIELDS);
  dailySupplySideRevenue.addUSDValue(directInstitutionalLenderYield, "Institutional Borrow Interest To Lenders");

  dailyRevenue.addUSDValue(institutionalProtocolFee, "Institutional Borrow Interest To Treasury");
  dailyRevenue.addUSDValue(instantWithdrawFee, "Instant Withdrawal Fees To Treasury");

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  };
};

const methodology = {
  Fees:
    "PayFi yield credited to Huma 2.0 LP token balances (PST/mPST), borrower interest and fees from Huma Institutional credit pools (protocol share across all pools plus direct lender share on non-Huma-2.0 pools), and instant withdrawal fees on Huma 2.0 redemptions.",
  Revenue:
    "Protocol share of borrower interest and fees accrued from Huma Institutional credit pools plus instant withdrawal fees collected on Huma 2.0 redemptions.",
  ProtocolRevenue:
    "All Huma Institutional protocol fees and Huma 2.0 instant withdrawal fees accrue to the Huma treasury.",
  SupplySideRevenue:
    "PayFi yield credited to Huma 2.0 PST and mPST holders plus borrower interest distributed to direct institutional lenders on pools not funded by Huma 2.0.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.ASSETS_YIELDS]:
      "PayFi yield credited to Huma 2.0 PST and mPST LP balances.",
    "Institutional Borrow Interest":
      "Protocol share of borrower interest and fee payments across all Huma Institutional credit pools plus direct institutional lender interest on pools not funded by Huma 2.0.",
    [METRIC.DEPOSIT_WITHDRAW_FEES]:
      "Instant withdrawal fees charged on Huma 2.0 redemptions, at a rate that varies with remaining pool liquidity, read from each withdrawal event.",
  },
  Revenue: {
    "Institutional Borrow Interest To Treasury":
      "Protocol share of Huma Institutional borrower interest and fee payments accruing to the Huma treasury.",
    "Instant Withdrawal Fees To Treasury":
      "Instant withdrawal fees on Huma 2.0 redemptions paid to the Huma treasury.",
  },
  ProtocolRevenue: {
    "Institutional Borrow Interest To Treasury":
      "Protocol share of Huma Institutional borrower interest and fee payments accruing to the Huma treasury.",
    "Instant Withdrawal Fees To Treasury":
      "Instant withdrawal fees on Huma 2.0 redemptions paid to the Huma treasury.",
  },
  SupplySideRevenue: {
    [METRIC.ASSETS_YIELDS]:
      "PayFi yield accruing to Huma 2.0 PST and mPST holders.",
    "Institutional Borrow Interest To Lenders":
      "Borrower interest distributed to direct institutional lenders on closed pools not funded by Huma 2.0.",
  },
};

const adapter: SimpleAdapter = {
  version: 1, // Dune adapters must be v1 (AGENTS.md)
  fetch,
  chains: [CHAIN.SOLANA],
  start: "2024-10-31", // first day with non-zero IncomeDistributedEvent income; Huma 2.0 launched 2025-04-09
  dependencies: [Dependencies.DUNE],
  isExpensiveAdapter: true,
  // Credit losses can make daily net ModeAssetsRefreshed deltas negative
  allowNegativeValue: true,
  methodology,
  breakdownMethodology,
};

export default adapter;
