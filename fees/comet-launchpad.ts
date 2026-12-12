// Comet launches tokens on Meteora DBC; a token that fills its curve graduates to Meteora DAMM v2.
// Creator rewards are paid by Comet, not by the DBC program (configs set creator_trading_fee_percentage = 0),
// so they are applied from Comet's published rates: https://www.comet.space/docs

import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { queryDuneSql } from "../helpers/dune";
import { assertDuneSolanaIndexed } from "../helpers/duneSolanaDex";
import { METRIC } from "../helpers/metrics";

const DBC_PROGRAM = "dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN";
const DAMM_V2_PROGRAM = "cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG";
// fee_claimer of every Comet DBC config and owner of each graduated pool's locked LP position
const PARTNER = "2hLUd2711sBFeo4xzceB4b87sV4dmicDuhTnxXDvLuz1";
// Creator share of the curve volume: Standard tokens / Holder rewards tokens (docs)
const CREATOR_CURVE_STANDARD = 0.005;
const CREATOR_CURVE_TAXED = 0.002;
// Creator share of the LP fees Comet claims: 0.5% / 0.1% of graduated volume (docs) out of the 1% the position earns
const CREATOR_DAMM_STANDARD = 0.5;
const CREATOR_DAMM_TAXED = 0.1;
// Day the first Comet config (E2bJfCiCtHYQBPfRDdc5rcE152VPDriCbNYHXPaJi4k1) was created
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
        -- only the V2 event carries config_parameters, and every config is emitted there
        SELECT
          config,
          MIN(quote_mint) AS quote_mint,
          MIN(CAST(JSON_EXTRACT_SCALAR(config_parameters, '$.ConfigParameters.pool_fees.PoolFeeParameters.base_fee.BaseFeeParameters.cliff_fee_numerator') AS DOUBLE)) / 1e9 AS curve_fee_rate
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
      -- Holder rewards tokens: Token-2022 InitializeTransferFeeConfig (0x1a00) on the base mint;
      -- its data ends with transfer_fee_basis_points (u16 LE) + maximum_fee (u64 LE)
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
        SELECT p.pool, p.mint, c.config, c.quote_mint, c.curve_fee_rate, COALESCE(t.tax_rate, 0) AS tax_rate
        FROM pools p
        JOIN configs c ON c.config = p.config
        LEFT JOIN taxed t ON t.mint = p.mint
      ),
      -- EvtSwap2 holds every DBC trade exactly once; Comet configs take all curve fees in the quote token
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
          -- the creator's cut is a share of the quote volume (total fee / fee rate)
          SUM((trading_fee + protocol_fee + referral_fee) / curve_fee_rate
              * IF(tax_rate > 0, ${CREATOR_CURVE_TAXED}, ${CREATOR_CURVE_STANDARD})) AS curve_creator_fee
        FROM curve_swaps
        GROUP BY token
      ),
      migrated AS (
        SELECT DISTINCT m.account_pool AS damm_pool, k.quote_mint, k.tax_rate
        FROM meteora_solana.dynamic_bonding_curve_call_migration_damm_v2 m
        JOIN tokens k ON k.mint = m.account_base_mint AND k.config = m.account_config
        WHERE m.call_block_date >= DATE '${START}'
          AND m.call_block_time < from_unixtime(${options.endTimestamp})
      ),
      -- quote-token (B) fees claimed by the partner's locked position; base-token fees are long-tail and left out
      lp AS (
        SELECT
          m.quote_mint AS token,
          SUM(CAST(c.fee_b_claimed AS DOUBLE)) AS lp_claimed,
          SUM(CAST(c.fee_b_claimed AS DOUBLE) * IF(m.tax_rate > 0, ${CREATOR_DAMM_TAXED}, ${CREATOR_DAMM_STANDARD})) AS lp_creator_fee
        FROM meteora_solana.cp_amm_evt_evtclaimpositionfee c
        JOIN migrated m ON m.damm_pool = c.pool
        WHERE c.owner = '${PARTNER}'
          AND c.evt_executing_account = '${DAMM_V2_PROGRAM}'
          AND c.evt_block_date >= CAST(from_unixtime(${options.startTimestamp}) AS DATE)
          AND c.evt_block_date <= CAST(from_unixtime(${options.endTimestamp}) AS DATE)
          AND c.evt_block_time >= from_unixtime(${options.startTimestamp})
          AND c.evt_block_time < from_unixtime(${options.endTimestamp})
        GROUP BY m.quote_mint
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
    const curveCreator = Math.floor(num(row.curve_creator_fee));
    const lpClaimed = Math.floor(num(row.lp_claimed));
    const lpCreator = Math.floor(num(row.lp_creator_fee));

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
    dailyHoldersRevenue: options.createBalances(),
    dailySupplySideRevenue,
  };
};

const breakdownMethodology = {
  Fees: {
    [LABELS.CurveFees]: "The 1.25% fee on every bonding-curve trade of a token launched on Comet.",
    [LABELS.LpFees]: "Pair-token LP fees, counted when claimed, earned by the permanently locked liquidity Comet holds in graduated tokens' Meteora DAMM v2 pools.",
  },
  Revenue: {
    [LABELS.ToComet]: "Comet's share of bonding-curve fees and graduated-pool LP fees after creator rewards: 70% funds the Comet Flywheel (buy-and-burn and liquidity for top tokens launched on Comet), 30% goes to the protocol.",
  },
  ProtocolRevenue: {
    [LABELS.ToComet]: "Comet's share of bonding-curve fees and graduated-pool LP fees after creator rewards, kept by Comet: 70% for the Comet Flywheel, 30% for the protocol.",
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
    Fees: "Fees traders pay on tokens launched on Comet: the 1.25% bonding-curve fee, plus the pair-token LP fees Comet's locked liquidity earns after a token graduates to Meteora DAMM v2 (counted when claimed). Excludes the Holder rewards transfer tax, which goes to token holders.",
    UserFees: "The 1.25% bonding-curve fee traders pay on tokens launched on Comet, plus the graduated-pool LP fees Comet claims.",
    Revenue: "Comet's share of bonding-curve fees and graduated-pool LP fees after paying token creators: 70% funds the Comet Flywheel (buy-and-burn and liquidity for top tokens launched on Comet), 30% goes to the protocol.",
    ProtocolRevenue: "Comet's share of bonding-curve fees and graduated-pool LP fees after paying token creators, kept by Comet for the Comet Flywheel and the protocol.",
    HoldersRevenue: "Zero: Comet has no platform token.",
    SupplySideRevenue: "Token creators' rewards on bonding-curve and graduated-pool fees, Meteora's protocol fee and interface referral fees on bonding-curve trades.",
  },
  breakdownMethodology,
};

export default adapter;
