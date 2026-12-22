import ADDRESSES from "../helpers/coreAssets.json";
import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { queryDuneSql } from "../helpers/dune";
import { assertDuneSolanaIndexed } from "../helpers/duneSolanaDex";
import { METRIC } from "../helpers/metrics";
import { isCoreAsset } from "../helpers/prices";

// treid (https://treid.fun) is a Solana launchpad on Meteora: every coin starts on a Dynamic Bonding Curve (DBC) and
// graduates to a DAMM v2 pool whose liquidity is permanently locked.
// How to recognise a treid coin: https://treid.fun/#/docs/integrate
const DBC_PROGRAM = "dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN";
const DAMM_V2_PROGRAM = "cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG";
// fee_claimer and leftover_receiver of every treid DBC config, e.g. 3jKfT1h896erT3PrxDXxe1padcPmn5eCo3Rzm4bTn2Gh.
// The fee claimer also signs the $TREID buybacks.
const FEE_CLAIMER = "4owmiPxaN9HzQeoFVJeDZvDEStpKrieNt8ynwWNKsQn6";
const LEFTOVER_RECEIVER = "7kcjobw864LLGcuqGa8QBSpqCctkepLBZTotdosRvQd5";
// The two pools $TREID (GKa5rhYpCPY94M65pF6fEbZizKUMS1xDmczSJBMYztrd) trades in, both quoted in SOL
const TREID_CURVE = "HUzPmdLadhMfJR55TBqn2u7VnkPn1mD4omgq5Vr74QMc"; // DBC, until it graduated on 2026-12-21
const TREID_POOL = "kzTbnYnqbdjk2s4AebJDwSDLvp96jCHznCKMvBQFSG5"; // DAMM v2, since then

const LAUNCH_DATE = "2026-12-19"; // the platform opened and $TREID, the first public coin, was created
const FIRST_CONFIG_DATE = "2026-11-01"; // configs are reused between coins, so some are older than the launch

const LABEL = {
  CURVE_FEES: "Bonding Curve Trading Fees",
  POOL_FEES: "Graduated Pool LP Fees",
  METEORA_FEES: "Protocol Fees To Meteora",
  REFERRAL_FEES: "Referral Fees",
  TO_TREID: "Trading Fees To treid",
  TO_CREATORS: "Trading Fees To Creators",
  TO_OTHER_LPS: "Graduated Pool Fees To Other LPs",
  BUYBACKS: METRIC.TOKEN_BUY_BACK,
};

interface Row {
  quote_mint: string;
  curve_fees: number;
  pool_fees: number;
  meteora_fees: number;
  referral_fees: number;
  creator_fees: number;
  other_lp_fees: number;
  buybacks: number;
}

const amount = (path: string) => `CAST(JSON_EXTRACT_SCALAR(s.swap_result, '$.SwapResult2.${path}') AS DECIMAL(38,0))`;

const getQuery = (start: number, end: number) => {
  const inWindow = `s.evt_block_date >= CAST(from_unixtime(${start}) AS DATE) AND s.evt_block_date <= CAST(from_unixtime(${end}) AS DATE)
          AND s.evt_block_time >= from_unixtime(${start}) AND s.evt_block_time < from_unixtime(${end})`;

  return `
    WITH
      -- treid creates its configs with create_config2, which emits EvtCreateConfigV2 (they are not in call_create_config)
      configs AS (
        SELECT config, MAX(quote_mint) AS quote_mint,
          MAX(CAST(COALESCE(
            JSON_EXTRACT_SCALAR(config_parameters, '$.creator_trading_fee_percentage'),
            JSON_EXTRACT_SCALAR(config_parameters, '$.ConfigParameters.creator_trading_fee_percentage')
          ) AS INT)) AS creator_pct
        FROM meteora_solana.dynamic_bonding_curve_evt_evtcreateconfigv2
        WHERE evt_executing_account = '${DBC_PROGRAM}'
          AND fee_claimer = '${FEE_CLAIMER}' AND leftover_receiver = '${LEFTOVER_RECEIVER}'
          AND evt_block_date >= DATE '${FIRST_CONFIG_DATE}'
        GROUP BY config
      ),
      -- EvtSwap2 holds every DBC trade once. treid configs take the whole fee in the quote token, on buys and sells
      curve_swaps AS (
        SELECT c.quote_mint, c.creator_pct,
          ${amount("trading_fee")} AS trading_fee,
          ${amount("protocol_fee")} AS protocol_fee,
          ${amount("referral_fee")} AS referral_fee
        FROM meteora_solana.dynamic_bonding_curve_evt_evtswap2 s
        JOIN configs c ON c.config = s.config
        WHERE s.evt_executing_account = '${DBC_PROGRAM}'
          AND ${inWindow}
      ),
      -- all migrated liquidity is locked in the migration transaction: creator_pct of it for the creator, the rest for treid.
      -- Joining on the lock event also makes sure only the migration that went through is used
      graduated AS (
        SELECT m.account_pool AS pool, c.quote_mint, c.creator_pct, l.evt_tx_id AS migration_tx,
          SUM(CAST(l.lock_liquidity_amount AS DOUBLE)) AS locked_liquidity
        FROM (
          SELECT DISTINCT account_pool, account_config, call_tx_id
          FROM meteora_solana.dynamic_bonding_curve_call_migration_damm_v2
          WHERE call_block_date >= DATE '${LAUNCH_DATE}'
        ) m
        JOIN configs c ON c.config = m.account_config
        JOIN meteora_solana.cp_amm_evt_evtpermanentlockposition l ON l.pool = m.account_pool AND l.evt_tx_id = m.call_tx_id
        WHERE l.evt_executing_account = '${DAMM_V2_PROGRAM}' AND l.evt_block_date >= DATE '${LAUNCH_DATE}'
        GROUP BY 1, 2, 3, 4
      ),
      -- anyone can add liquidity to a graduated pool, so each swap's fee is split by the liquidity present at
      -- that swap: events are replayed in on-chain order, down to the instruction inside a transaction
      pool_events AS (
        SELECT s.pool, s.evt_block_slot AS slot, s.evt_tx_index AS tx_index,
          s.evt_outer_instruction_index AS outer_index, COALESCE(s.evt_inner_instruction_index, 0) AS inner_index, 0 AS is_swap,
          CASE WHEN CAST(s.change_type AS INT) = 0 THEN CAST(s.liquidity_delta AS DOUBLE) ELSE -CAST(s.liquidity_delta AS DOUBLE) END AS liquidity_change,
          CAST(0 AS DECIMAL(38,0)) AS lp_fee, CAST(0 AS DECIMAL(38,0)) AS protocol_fee, CAST(0 AS DECIMAL(38,0)) AS referral_fee
        FROM meteora_solana.cp_amm_evt_evtliquiditychange s
        JOIN graduated g ON g.pool = s.pool
        WHERE s.evt_executing_account = '${DAMM_V2_PROGRAM}' AND s.evt_tx_id <> g.migration_tx
          AND s.evt_block_date >= DATE '${LAUNCH_DATE}' AND s.evt_block_time < from_unixtime(${end})
        UNION ALL
        SELECT s.pool, s.evt_block_slot, s.evt_tx_index, s.evt_outer_instruction_index, COALESCE(s.evt_inner_instruction_index, 0), 1, 0,
          -- the program renamed this field from trading_fee to claiming_fee
          COALESCE(${amount("claiming_fee")}, ${amount("trading_fee")}),
          ${amount("protocol_fee")},
          ${amount("referral_fee")}
        FROM meteora_solana.cp_amm_evt_evtswap2 s
        JOIN graduated g ON g.pool = s.pool
        WHERE s.evt_executing_account = '${DAMM_V2_PROGRAM}'
          AND ${inWindow}
      ),
      pool_swaps AS (
        SELECT g.quote_mint, g.creator_pct, e.lp_fee, e.protocol_fee, e.referral_fee,
          g.locked_liquidity / (g.locked_liquidity + GREATEST(e.other_liquidity, 0)) AS locked_share
        FROM (
          SELECT *, SUM(liquidity_change) OVER (PARTITION BY pool ORDER BY slot, tx_index, outer_index, inner_index ROWS UNBOUNDED PRECEDING) AS other_liquidity
          FROM pool_events
        ) e
        JOIN graduated g ON g.pool = e.pool
        WHERE e.is_swap = 1
      ),
      -- SOL the fee claimer spends on $TREID; half of the bought tokens is then burned, half goes to the staking pool,
      -- e.g. tx 2pN8WSV5MSt4b5QjqHWR4LLbtZAN1va3BcwESnT1cJ4yxw6BNXmrxHBRpKLNZu6fKWQQJs7JDtvfRkXLezrBnN5Z
      buybacks AS (
        SELECT ${amount("included_fee_input_amount")} AS spent
        FROM meteora_solana.dynamic_bonding_curve_evt_evtswap2 s
        WHERE s.evt_executing_account = '${DBC_PROGRAM}' AND s.pool = '${TREID_CURVE}'
          AND s.evt_tx_signer = '${FEE_CLAIMER}' AND CAST(s.trade_direction AS INT) = 1
          AND ${inWindow}
        UNION ALL
        SELECT ${amount("included_fee_input_amount")}
        FROM meteora_solana.cp_amm_evt_evtswap2 s
        WHERE s.evt_executing_account = '${DAMM_V2_PROGRAM}' AND s.pool = '${TREID_POOL}'
          AND s.evt_tx_signer = '${FEE_CLAIMER}' AND CAST(s.trade_direction AS INT) = 1
          AND ${inWindow}
      ),
      flows AS (
        SELECT quote_mint, trading_fee AS curve_fees, 0 AS pool_fees, protocol_fee AS meteora_fees, referral_fee AS referral_fees,
          CAST(trading_fee AS DOUBLE) * creator_pct / 100 AS creator_fees, 0 AS other_lp_fees, 0 AS buybacks
        FROM curve_swaps
        UNION ALL
        SELECT quote_mint, 0, lp_fee, protocol_fee, referral_fee,
          CAST(lp_fee AS DOUBLE) * locked_share * creator_pct / 100, CAST(lp_fee AS DOUBLE) * (1 - locked_share), 0
        FROM pool_swaps
        UNION ALL
        SELECT '${ADDRESSES.solana.SOL}', 0, 0, 0, 0, 0, 0, spent
        FROM buybacks
      )
    SELECT quote_mint,
      SUM(curve_fees) AS curve_fees, SUM(pool_fees) AS pool_fees, SUM(meteora_fees) AS meteora_fees, SUM(referral_fees) AS referral_fees,
      SUM(creator_fees) AS creator_fees, SUM(other_lp_fees) AS other_lp_fees, SUM(buybacks) AS buybacks
    FROM flows
    GROUP BY quote_mint
  `;
};

const fetch = async (options: FetchOptions) => {
  assertDuneSolanaIndexed(options);
  const rows: Row[] = await queryDuneSql(options, getQuery(options.startTimestamp, options.endTimestamp));

  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  for (const row of rows) {
    // a coin can be paired with any Solana token: thinly traded pairs are left out, their price can't be trusted
    if (!isCoreAsset(CHAIN.SOLANA, row.quote_mint)) continue;
    const curve = Number(row.curve_fees ?? 0);
    const pool = Number(row.pool_fees ?? 0);
    const meteora = Number(row.meteora_fees ?? 0);
    const referral = Number(row.referral_fees ?? 0);
    const creators = Number(row.creator_fees ?? 0);
    const otherLps = Number(row.other_lp_fees ?? 0);

    dailyFees.add(row.quote_mint, curve, LABEL.CURVE_FEES);
    dailyFees.add(row.quote_mint, pool, LABEL.POOL_FEES);
    dailyFees.add(row.quote_mint, meteora, LABEL.METEORA_FEES);
    dailyFees.add(row.quote_mint, referral, LABEL.REFERRAL_FEES);

    dailyRevenue.add(row.quote_mint, curve + pool - creators - otherLps, LABEL.TO_TREID);
    dailyHoldersRevenue.add(row.quote_mint, Number(row.buybacks ?? 0), LABEL.BUYBACKS);

    dailySupplySideRevenue.add(row.quote_mint, creators, LABEL.TO_CREATORS);
    dailySupplySideRevenue.add(row.quote_mint, otherLps, LABEL.TO_OTHER_LPS);
    dailySupplySideRevenue.add(row.quote_mint, meteora, LABEL.METEORA_FEES);
    dailySupplySideRevenue.add(row.quote_mint, referral, LABEL.REFERRAL_FEES);
  }

  // buybacks are paid out of treid's own share
  const dailyProtocolRevenue = dailyRevenue.clone();
  dailyProtocolRevenue.subtract(dailyHoldersRevenue, LABEL.TO_TREID);

  return { dailyFees, dailyUserFees: dailyFees, dailyRevenue, dailyProtocolRevenue, dailyHoldersRevenue, dailySupplySideRevenue };
};

const methodology = {
  Fees: "Trading fees on coins launched on treid: 1% of every trade on the bonding curve and in the graduated Meteora DAMM v2 pool, plus the higher opening fee (sniper trap) that steps down to 1% in the first 30 seconds to 5 minutes of a coin. Coin taxes (Token-2022 transfer fees that go to a coin's holders, burns and creator) are not counted.",
  UserFees: "The same trading fees, paid by the traders.",
  Revenue: "treid's share of the trading fees: what is left after Meteora's protocol fee, referral fees and the creator's share (0-50% of the rest, fixed on-chain per coin), on the curve and from treid's locked liquidity in graduated pools. Rewards treid later pays to callers and the burns of other coins it funds are not deducted.",
  ProtocolRevenue: "treid's share of the trading fees minus the $TREID buybacks paid from it.",
  HoldersRevenue: "SOL treid spends on buying $TREID on the open market; half of the bought tokens is burned and half goes to $TREID stakers.",
  SupplySideRevenue: "The coin creators' share, fees earned by other liquidity providers in graduated pools, Meteora's protocol fee and referral fees.",
};

const breakdownMethodology = {
  Fees: {
    [LABEL.CURVE_FEES]: "Trading fees on the bonding curve, including the sniper trap, without Meteora's protocol fee.",
    [LABEL.POOL_FEES]: "Trading fees in graduated DAMM v2 pools, without Meteora's protocol fee.",
    [LABEL.METEORA_FEES]: "Meteora's 20% cut of the trading fee on the curve and in graduated pools.",
    [LABEL.REFERRAL_FEES]: "Paid to the app that routed the trade, out of Meteora's cut.",
  },
  Revenue: {
    [LABEL.TO_TREID]: "treid's share of the curve fees and the fees of its locked liquidity in graduated pools.",
  },
  ProtocolRevenue: {
    [LABEL.TO_TREID]: "treid's share of the trading fees, net of $TREID buybacks.",
  },
  HoldersRevenue: {
    [LABEL.BUYBACKS]: "SOL spent on $TREID buybacks: half of the tokens is burned, half goes to $TREID stakers.",
  },
  SupplySideRevenue: {
    [LABEL.TO_CREATORS]: "The coin creators' share of the curve fees and the fees of their locked liquidity in graduated pools.",
    [LABEL.TO_OTHER_LPS]: "Graduated pool fees earned by liquidity that others added after graduation.",
    [LABEL.METEORA_FEES]: "Meteora's 20% cut of the trading fee on the curve and in graduated pools.",
    [LABEL.REFERRAL_FEES]: "Paid to the app that routed the trade, out of Meteora's cut.",
  },
};

const adapter: SimpleAdapter = {
  version: 1, // Dune queries run once a day
  fetch,
  chains: [CHAIN.SOLANA],
  start: LAUNCH_DATE,
  dependencies: [Dependencies.DUNE],
  isExpensiveAdapter: true,
  doublecounted: true, // the same trades are counted on Meteora DBC and DAMM v2
  allowNegativeValue: true, // buybacks spend fees of earlier days, so protocol revenue can be below zero on a quiet day
  methodology,
  breakdownMethodology,
};

export default adapter;
