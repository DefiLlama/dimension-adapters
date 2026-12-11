/**
 * Comet (https://www.comet.space) - Solana token launchpad on Meteora Dynamic Bonding Curve
 * (dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN). A token that fills its curve graduates to
 * Meteora DAMM v2 (cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG).
 *
 * WHAT IDENTIFIES COMET ON CHAIN
 *
 * Every Comet DBC config has the same fee_claimer, the Comet partner wallet
 * 2hLUd2711sBFeo4xzceB4b87sV4dmicDuhTnxXDvLuz1. fee_claimer is fixed when a config is created, so it is
 * the ownership key (launch transactions are signed by each creator's own wallet, so tx signers are
 * not usable). All Comet configs are Token-2022 (token_type 1).
 *
 * FEES (1.25% of the quote side of every bonding-curve trade; cliff_fee_numerator 12_500_000 / 1e9 on
 * every Comet config, read per config below)
 *
 *   20% of the curve fee is Meteora's protocol fee: EvtSwap2 protocol_fee, plus the referral_fee leg
 *       handed to the interface that built the swap.
 *   80% (EvtSwap2 trading_fee) is claimed by the partner. Comet pays the token creator out of it off chain
 *       (configs set creator_trading_fee_percentage = 0): 0.5% of the curve volume for a Standard token,
 *       0.2% for a Holder rewards token. The rest is Comet's revenue (70% Ecosystem Flywheel, 30% team).
 *       Source: Comet settings fees.creatorShare { standardCurve: 0.005, taxedCurve: 0.002 }.
 *
 * AFTER GRADUATION (DAMM v2): 100% of the migrated liquidity is a permanently locked partner position
 * (partner_permanent_locked_liquidity_percentage = 100); the Ecosystem Flywheel wallet
 * G9Gpf6x3je8NUsPdKX3MAom6im86MV6YqyxirFHKdzci adds more locked positions. Fees claimed by either are
 * split the same way: 50% to the creator of a Standard token, 10% of a Holder rewards token
 * (fees.creatorShare { standardDamm: 0.5, taxedDamm: 0.1 }), the rest is Comet's revenue. Meteora's DAMM
 * protocol fee and other LPs' fees are left to the Meteora adapters. Counted when claimed.
 *
 * HOLDER REWARDS TOKENS carry a Token-2022 transfer fee (0.5%, 1% or 3%, set at mint creation:
 * InitializeTransferFeeConfig, immutable), which is how they are told apart from Standard tokens here
 * (only to pick the creator's share). That transfer tax is paid out to the token's holders by Comet's
 * rewards wallet; it is not counted by this adapter (the amount actually withheld is not observable per
 * trade without estimating it).
 *
 * Source of the split rules: Comet backend (fees.creatorShare settings, revenueSplit 70/30).
 * Website https://www.comet.space ; X https://x.com/cometdotspace
 */

import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { queryDuneSql } from "../helpers/dune";
import { assertDuneSolanaIndexed } from "../helpers/duneSolanaDex";
import { METRIC } from "../helpers/metrics";

const DBC_PROGRAM = "dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN";
const DAMM_V2_PROGRAM = "cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG";
// fee_claimer of every Comet DBC config (and owner of the locked LP position of every graduated pool)
const PARTNER = "2hLUd2711sBFeo4xzceB4b87sV4dmicDuhTnxXDvLuz1";
// Comet Ecosystem Flywheel wallet: its locked DAMM v2 positions' fees are split like the partner's
const FLYWHEEL = "G9Gpf6x3je8NUsPdKX3MAom6im86MV6YqyxirFHKdzci";
// Creator cut of the bonding-curve volume (Comet settings fees.creatorShare.standardCurve / taxedCurve)
const CREATOR_CURVE_STANDARD = 0.005;
const CREATOR_CURVE_TAXED = 0.002;
// Creator share of graduated-pool LP fee claims (fees.creatorShare.standardDamm / taxedDamm)
const CREATOR_DAMM_STANDARD = 0.5;
const CREATOR_DAMM_TAXED = 0.1;
// Day the first Comet config (E2bJfCiCtHYQBPfRDdc5rcE152VPDriCbNYHXPaJi4k1) and pool were created on mainnet
const START = "2026-11-27";

const LABELS = {
  CurveFees: "Bonding Curve Trading Fees",
  LpFees: "Graduated Pool LP Fees",
  ToComet: "Trading Fees To Comet",
  Creators: METRIC.CREATOR_FEES,
  Meteora: "Protocol Fees To Meteora",
  Referral: "Referral Fees",
};

type Row = {
  token: string;
  curve_trading_fee: string | number | null;
  curve_protocol_fee: string | number | null;
  curve_referral_fee: string | number | null;
  curve_creator_fee: string | number | null;
  lp_claimed: string | number | null;
  lp_creator_fee: string | number | null;
};

const num = (v: string | number | null) => Number(v ?? 0);

const fetch = async (options: FetchOptions) => {
  assertDuneSolanaIndexed(options);

  const rows: Row[] = await queryDuneSql(
    options,
    `
    WITH
      configs AS (
        -- Every config is emitted into both EvtCreateConfig and EvtCreateConfigV2; only V2 carries
        -- config_parameters, so V2 alone is the full list (same rule as fees/fusedpad).
        SELECT
          config,
          MIN(quote_mint) AS quote_mint,
          MIN(CAST(JSON_EXTRACT_SCALAR(config_parameters, '$.ConfigParameters.pool_fees.PoolFeeParameters.base_fee.BaseFeeParameters.cliff_fee_numerator') AS DOUBLE)) / 1e9 AS curve_fee_rate,
          MIN(CAST(JSON_EXTRACT_SCALAR(config_parameters, '$.ConfigParameters.migrated_pool_fee.MigratedPoolFee.pool_fee_bps') AS DOUBLE)) / 1e4 AS damm_fee_rate
        FROM meteora_solana.dynamic_bonding_curve_evt_evtcreateconfigv2
        WHERE fee_claimer = '${PARTNER}'
        GROUP BY config
      ),
      pools AS (
        SELECT DISTINCT p.account_pool AS pool, p.account_base_mint AS mint, p.account_config AS config
        FROM meteora_solana.dynamic_bonding_curve_call_initialize_virtual_pool_with_token2022 p
        WHERE p.account_config IN (SELECT config FROM configs)
          AND p.call_executing_account = '${DBC_PROGRAM}'
          AND p.call_block_date >= DATE '${START}'
          AND p.call_block_time < from_unixtime(${options.endTimestamp})
      ),
      -- Holder rewards tokens: InitializeTransferFeeConfig (Token-2022 instruction 26, sub 0) on the base
      -- mint at pool creation. Its data ends with transfer_fee_basis_points (u16 LE) + maximum_fee (u64 LE).
      taxed AS (
        SELECT
          call_account_arguments[1] AS mint,
          MAX(bytearray_to_bigint(bytearray_reverse(bytearray_substring(call_data, bytearray_length(call_data) - 9, 2)))) / 1e4 AS tax_rate
        FROM spl_token_2022_solana.spl_token_2022_call_transferfeeextension
        WHERE bytearray_substring(call_data, 1, 2) = 0x1a00
          AND call_account_arguments[1] IN (SELECT mint FROM pools)
          AND call_block_date >= DATE '${START}'
          AND call_block_time < from_unixtime(${options.endTimestamp})
        GROUP BY 1
      ),
      tokens AS (
        SELECT p.pool, p.mint, c.config, c.quote_mint, c.curve_fee_rate, c.damm_fee_rate, COALESCE(t.tax_rate, 0) AS tax_rate
        FROM pools p
        JOIN configs c ON c.config = p.config
        LEFT JOIN taxed t ON t.mint = p.mint
      ),
      -- EvtSwap2 holds every DBC trade exactly once (legacy swap emits EvtSwap + EvtSwap2). All fees are
      -- in the quote token (collect_fee_mode 0 on every Comet config).
      curve_swaps AS (
        SELECT
          k.quote_mint AS token,
          k.curve_fee_rate,
          k.tax_rate,
          CAST(JSON_EXTRACT_SCALAR(s.swap_result, '$.SwapResult2.trading_fee') AS DOUBLE) AS trading_fee,
          CAST(JSON_EXTRACT_SCALAR(s.swap_result, '$.SwapResult2.protocol_fee') AS DOUBLE) AS protocol_fee,
          CAST(JSON_EXTRACT_SCALAR(s.swap_result, '$.SwapResult2.referral_fee') AS DOUBLE) AS referral_fee
        FROM meteora_solana.dynamic_bonding_curve_evt_evtswap2 s
        JOIN tokens k ON k.pool = s.pool
        WHERE s.evt_executing_account = '${DBC_PROGRAM}'
          AND s.evt_block_date >= CAST(from_unixtime(${options.startTimestamp}) AS DATE)
          AND s.evt_block_date <= CAST(from_unixtime(${options.endTimestamp}) AS DATE)
          AND s.evt_block_time >= from_unixtime(${options.startTimestamp})
          AND s.evt_block_time < from_unixtime(${options.endTimestamp})
      ),
      curve AS (
        SELECT
          token,
          SUM(trading_fee) AS curve_trading_fee,
          SUM(protocol_fee) AS curve_protocol_fee,
          SUM(referral_fee) AS curve_referral_fee,
          -- quote volume = total fee / fee rate; creator cut is a share of that volume
          SUM((trading_fee + protocol_fee + referral_fee) / curve_fee_rate
              * IF(tax_rate > 0, ${CREATOR_CURVE_TAXED}, ${CREATOR_CURVE_STANDARD})) AS curve_creator_fee
        FROM curve_swaps
        GROUP BY token
      ),
      migrated AS (
        SELECT DISTINCT m.account_pool AS damm_pool, k.mint, k.quote_mint, k.damm_fee_rate, k.tax_rate
        FROM meteora_solana.dynamic_bonding_curve_call_migration_damm_v2 m
        JOIN tokens k ON k.mint = m.account_base_mint AND k.config = m.account_config
        WHERE m.call_block_date >= DATE '${START}'
          AND m.call_block_time < from_unixtime(${options.endTimestamp})
      ),
      -- Fees of the partner's and the Flywheel's locked positions, when claimed (token A = base, B = quote)
      lp_claims AS (
        SELECT m.mint, m.quote_mint, m.tax_rate,
          CAST(c.fee_a_claimed AS DOUBLE) AS fee_a,
          CAST(c.fee_b_claimed AS DOUBLE) AS fee_b
        FROM meteora_solana.cp_amm_evt_evtclaimpositionfee c
        JOIN migrated m ON m.damm_pool = c.pool
        WHERE c.owner IN ('${PARTNER}', '${FLYWHEEL}')
          AND c.evt_executing_account = '${DAMM_V2_PROGRAM}'
          AND c.evt_block_date >= CAST(from_unixtime(${options.startTimestamp}) AS DATE)
          AND c.evt_block_date <= CAST(from_unixtime(${options.endTimestamp}) AS DATE)
          AND c.evt_block_time >= from_unixtime(${options.startTimestamp})
          AND c.evt_block_time < from_unixtime(${options.endTimestamp})
      ),
      lp AS (
        SELECT token, SUM(claimed) AS lp_claimed, SUM(claimed * creator_share) AS lp_creator_fee
        FROM (
          SELECT quote_mint AS token, fee_b AS claimed, IF(tax_rate > 0, ${CREATOR_DAMM_TAXED}, ${CREATOR_DAMM_STANDARD}) AS creator_share FROM lp_claims
          UNION ALL
          SELECT mint AS token, fee_a AS claimed, IF(tax_rate > 0, ${CREATOR_DAMM_TAXED}, ${CREATOR_DAMM_STANDARD}) AS creator_share FROM lp_claims
        ) x
        WHERE claimed > 0
        GROUP BY token
      )
    SELECT
      token,
      CAST(SUM(curve_trading_fee) AS VARCHAR) AS curve_trading_fee,
      CAST(SUM(curve_protocol_fee) AS VARCHAR) AS curve_protocol_fee,
      CAST(SUM(curve_referral_fee) AS VARCHAR) AS curve_referral_fee,
      CAST(SUM(curve_creator_fee) AS VARCHAR) AS curve_creator_fee,
      CAST(SUM(lp_claimed) AS VARCHAR) AS lp_claimed,
      CAST(SUM(lp_creator_fee) AS VARCHAR) AS lp_creator_fee
    FROM (
      SELECT token, curve_trading_fee, curve_protocol_fee, curve_referral_fee, curve_creator_fee,
        0 AS lp_claimed, 0 AS lp_creator_fee FROM curve
      UNION ALL
      SELECT token, 0, 0, 0, 0, lp_claimed, lp_creator_fee FROM lp
    ) t
    GROUP BY token
  `,
  );

  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  for (const row of rows) {
    const trading = Math.floor(num(row.curve_trading_fee));
    const protocol = Math.floor(num(row.curve_protocol_fee));
    const referral = Math.floor(num(row.curve_referral_fee));
    // the creator's cut never exceeds what the partner receives
    const curveCreator = Math.min(trading, Math.floor(num(row.curve_creator_fee)));
    const lpClaimed = Math.floor(num(row.lp_claimed));
    const lpCreator = Math.min(lpClaimed, Math.floor(num(row.lp_creator_fee)));

    dailyFees.add(row.token, trading + protocol + referral, LABELS.CurveFees);
    dailyFees.add(row.token, lpClaimed, LABELS.LpFees);

    dailyRevenue.add(row.token, trading - curveCreator + lpClaimed - lpCreator, LABELS.ToComet);

    dailySupplySideRevenue.add(row.token, curveCreator + lpCreator, LABELS.Creators);
    dailySupplySideRevenue.add(row.token, protocol, LABELS.Meteora);
    dailySupplySideRevenue.add(row.token, referral, LABELS.Referral);
  }

  return {
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
    // Comet has no platform token
    dailyHoldersRevenue: options.createBalances(),
    dailySupplySideRevenue,
  };
};

const breakdownMethodology = {
  Fees: {
    [LABELS.CurveFees]: "The 1.25% fee on every trade of a Comet token on its Meteora bonding curve.",
    [LABELS.LpFees]: "LP fees earned, when claimed, by the permanently locked liquidity Comet and its Ecosystem Flywheel hold in graduated tokens' Meteora DAMM v2 pools.",
  },
  Revenue: {
    [LABELS.ToComet]: "Comet's share of bonding-curve fees and of its graduated-pool LP fees after the creator's cut, used for the Ecosystem Flywheel (buybacks and liquidity for Comet tokens) and the team.",
  },
  ProtocolRevenue: {
    [LABELS.ToComet]: "Comet's share of bonding-curve fees and of its graduated-pool LP fees after the creator's cut, used for the Ecosystem Flywheel (buybacks and liquidity for Comet tokens) and the team.",
  },
  SupplySideRevenue: {
    [LABELS.Creators]: "Token creators' rewards: 0.5% of the curve volume of Standard tokens (0.2% of Holder rewards tokens), plus 50% (10%) of the graduated-pool LP fees Comet claims.",
    [LABELS.Meteora]: "Meteora's protocol share (20% of the bonding-curve fee).",
    [LABELS.Referral]: "Part of Meteora's protocol share paid to the interface that built the swap.",
  },
};

const adapter: SimpleAdapter = {
  // Dune queries run once a day; version 2 would re-run the same query hourly.
  version: 1,
  fetch,
  chains: [CHAIN.SOLANA],
  start: START,
  dependencies: [Dependencies.DUNE],
  isExpensiveAdapter: true,
  doublecounted: true, // Meteora DBC / DAMM v2 adapters also see these pools
  methodology: {
    Fees: "All fees traders pay on Comet tokens: the 1.25% bonding-curve fee, the LP fees Comet's locked liquidity earns after a token graduates to Meteora DAMM v2 (counted when claimed).",
    UserFees: "All fees traders pay on Comet tokens: the 1.25% bonding-curve fee, and Comet's graduated-pool LP fees.",
    Revenue: "Comet's share of bonding-curve fees and graduated-pool LP fees after paying token creators, used for the Ecosystem Flywheel (buybacks and liquidity for Comet tokens) and the team.",
    ProtocolRevenue: "Comet's share of bonding-curve fees and graduated-pool LP fees after paying token creators, kept by the protocol for the Ecosystem Flywheel and the team.",
    HoldersRevenue: "Zero: Comet has no platform token.",
    SupplySideRevenue: "Token creators' rewards, Meteora's protocol fee and interface referral fees on bonding-curve trades.",
  },
  breakdownMethodology,
};

export default adapter;
