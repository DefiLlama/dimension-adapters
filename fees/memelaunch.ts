// MemeLaunch (memelaunchs.com) launches Solana meme coins on Meteora's Dynamic Bonding Curve.
// Every MemeLaunch config (the default one and the per-coin configs made when a creator picks a custom
// supply or liquidity setting) has the same fee_claimer, so configs are found by that wallet.
// Curve trades pay a 1% fee (higher anti-sniper fee for about the first two minutes after launch):
// 20% goes to the Meteora protocol, and the rest is split 50/50 between the coin's creator and MemeLaunch
// (creator_trading_fee_percentage = 50 on every config). Fees are taken in SOL.
// Only bonding-curve fees are counted; graduated Meteora pools are left to the Meteora adapters.

import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { queryDuneSql } from "../helpers/dune";
import { assertDuneSolanaIndexed } from "../helpers/duneSolanaDex";
import { METRIC } from "../helpers/metrics";

const DBC_PROGRAM = "dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN";
// fee_claimer of every MemeLaunch DBC config (default config: 3zQ3qpYFpqjjW4d1raY7QuzUdqrxEiL1CnrbjwqMcePn)
const PARTNER = "ExeFAowz6yCjebZ6ZLmWVUXBpBV3qtryGq64kuXmCqf7";
// Day the first MemeLaunch coin launched
const START = "2026-08-24";

const LABELS = {
  CurveFees: "Bonding Curve Trading Fees",
  ToMemeLaunch: "Trading Fees To MemeLaunch",
  Creators: METRIC.CREATOR_FEES,
  Meteora: "Protocol Fees To Meteora",
  Referral: "Referral Fees",
};

type Row = {
  token: string;
  trading_fee: string | number | null;
  creator_fee: string | number | null;
  protocol_fee: string | number | null;
  referral_fee: string | number | null;
};

const num = (v: string | number | null) => Number(v ?? 0);

const fetch = async (options: FetchOptions) => {
  assertDuneSolanaIndexed(options);

  const rows: Row[] = await queryDuneSql(
    options,
    `
    WITH
      configs AS (
        SELECT
          config,
          MIN(quote_mint) AS quote_mint,
          MAX(CAST(JSON_EXTRACT_SCALAR(config_parameters, '$.ConfigParameters.creator_trading_fee_percentage') AS DOUBLE)) AS creator_pct
        FROM meteora_solana.dynamic_bonding_curve_evt_evtcreateconfigv2
        WHERE fee_claimer = '${PARTNER}'
        GROUP BY config
      ),
      pools AS (
        SELECT DISTINCT account_pool AS pool, account_config AS config
        FROM meteora_solana.dynamic_bonding_curve_call_initialize_virtual_pool_with_spl_token
        WHERE account_config IN (SELECT config FROM configs)
          AND call_executing_account = '${DBC_PROGRAM}'
          AND call_block_date >= DATE '${START}'
          AND call_block_time < from_unixtime(${options.endTimestamp})
        UNION
        SELECT DISTINCT account_pool AS pool, account_config AS config
        FROM meteora_solana.dynamic_bonding_curve_call_initialize_virtual_pool_with_token2022
        WHERE account_config IN (SELECT config FROM configs)
          AND call_executing_account = '${DBC_PROGRAM}'
          AND call_block_date >= DATE '${START}'
          AND call_block_time < from_unixtime(${options.endTimestamp})
      ),
      -- EvtSwap2 holds every DBC trade exactly once; MemeLaunch configs take all curve fees in the quote token
      swaps AS (
        SELECT
          c.quote_mint AS token,
          COALESCE(c.creator_pct, 50) AS creator_pct,
          CAST(JSON_EXTRACT_SCALAR(s.swap_result, '$.SwapResult2.trading_fee') AS DOUBLE) AS trading_fee,
          CAST(JSON_EXTRACT_SCALAR(s.swap_result, '$.SwapResult2.protocol_fee') AS DOUBLE) AS protocol_fee,
          CAST(JSON_EXTRACT_SCALAR(s.swap_result, '$.SwapResult2.referral_fee') AS DOUBLE) AS referral_fee
        FROM meteora_solana.dynamic_bonding_curve_evt_evtswap2 s
        JOIN pools p ON p.pool = s.pool
        JOIN configs c ON c.config = p.config
        WHERE s.evt_executing_account = '${DBC_PROGRAM}'
          AND s.evt_block_date >= CAST(from_unixtime(${options.startTimestamp}) AS DATE)
          AND s.evt_block_date <= CAST(from_unixtime(${options.endTimestamp}) AS DATE)
          AND s.evt_block_time >= from_unixtime(${options.startTimestamp})
          AND s.evt_block_time < from_unixtime(${options.endTimestamp})
      )
    SELECT
      token,
      SUM(COALESCE(trading_fee, 0)) AS trading_fee,
      -- Meteora rounds the creator share down on every swap, so floor per swap before summing
      SUM(FLOOR(COALESCE(trading_fee, 0) * creator_pct / 100)) AS creator_fee,
      SUM(COALESCE(protocol_fee, 0)) AS protocol_fee,
      SUM(COALESCE(referral_fee, 0)) AS referral_fee
    FROM swaps
    GROUP BY token
    `
  );

  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  for (const row of rows) {
    const trading = Math.floor(num(row.trading_fee));
    const creator = Math.floor(num(row.creator_fee));
    const protocol = Math.floor(num(row.protocol_fee));
    const referral = Math.floor(num(row.referral_fee));

    dailyFees.add(row.token, trading + protocol + referral, LABELS.CurveFees);

    dailyRevenue.add(row.token, trading - creator, LABELS.ToMemeLaunch);

    dailySupplySideRevenue.add(row.token, creator, LABELS.Creators);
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
    [LABELS.CurveFees]: "The fee on every bonding-curve trade of a token launched on MemeLaunch: 1%, higher for about the first two minutes after launch (anti-sniper fee).",
  },
  Revenue: {
    [LABELS.ToMemeLaunch]: "MemeLaunch's half of the trading fee left after Meteora's protocol fee.",
  },
  ProtocolRevenue: {
    [LABELS.ToMemeLaunch]: "MemeLaunch's half of the trading fee left after Meteora's protocol fee.",
  },
  SupplySideRevenue: {
    [LABELS.Creators]: "The token creator's half of the trading fee left after Meteora's protocol fee, claimable on-chain.",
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
  doublecounted: true, // the Meteora DBC adapter also sees these pools
  methodology: {
    Fees: "Fees traders pay on bonding-curve trades of tokens launched on MemeLaunch (1%, higher for about two minutes after launch). Graduated Meteora pools are not counted.",
    UserFees: "The bonding-curve trading fee paid by traders of tokens launched on MemeLaunch.",
    Revenue: "MemeLaunch's share: half of the trading fee left after Meteora's protocol fee.",
    ProtocolRevenue: "MemeLaunch's share: half of the trading fee left after Meteora's protocol fee.",
    HoldersRevenue: "Zero: MemeLaunch has no platform token.",
    SupplySideRevenue: "Token creators' half of the trading fee, Meteora's protocol fee and interface referral fees.",
  },
  breakdownMethodology,
};

export default adapter;
