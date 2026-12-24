import ADDRESSES from "../helpers/coreAssets.json";
import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { queryDuneSql } from "../helpers/dune";
import { assertDuneSolanaIndexed } from "../helpers/duneSolanaDex";
import { METRIC } from "../helpers/metrics";
import { isCoreAsset } from "../helpers/prices";

const DBC_PROGRAM = "dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN";
const DAMM_V2_PROGRAM = "cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG";
// Set on every treid DBC config (https://treid.fun/#/docs/integrate); the fee claimer also signs the $TREID buybacks
const FEE_CLAIMER = "4owmiPxaN9HzQeoFVJeDZvDEStpKrieNt8ynwWNKsQn6";
const LEFTOVER_RECEIVER = "7kcjobw864LLGcuqGa8QBSpqCctkepLBZTotdosRvQd5";
// $TREID (GKa5rhYpCPY94M65pF6fEbZizKUMS1xDmczSJBMYztrd) pools, both quoted in SOL
const TREID_CURVE = "HUzPmdLadhMfJR55TBqn2u7VnkPn1mD4omgq5Vr74QMc";
const TREID_POOL = "kzTbnYnqbdjk2s4AebJDwSDLvp96jCHznCKMvBQFSG5";

const LAUNCH_DATE = "2026-12-19";
const FIRST_CONFIG_DATE = "2026-10-27"; // creation of the oldest treid config, 54oYmgLA...

const LABEL = {
  TRADING_FEES: METRIC.TRADING_FEES,
  METEORA_FEES: "Protocol Fees To Meteora",
  REFERRAL_FEES: "Referral Fees",
  TO_TREID: "Trading Fees To treid",
  TO_CREATORS: "Trading Fees To Creators",
  BUYBACKS: METRIC.TOKEN_BUY_BACK,
};

interface Row {
  quote_mint: string;
  lp_fees: number;
  meteora_fees: number;
  referral_fees: number;
  creator_fees: number;
  buybacks: number;
}

const amount = (field: string) => `CAST(JSON_EXTRACT_SCALAR(s.swap_result, '$.SwapResult2.${field}') AS DOUBLE)`;

const getQuery = ({ startTimestamp, endTimestamp }: FetchOptions) => {
  const inWindow = `s.evt_block_date >= CAST(from_unixtime(${startTimestamp}) AS DATE) AND s.evt_block_date <= CAST(from_unixtime(${endTimestamp}) AS DATE)
        AND s.evt_block_time >= from_unixtime(${startTimestamp}) AND s.evt_block_time < from_unixtime(${endTimestamp})`;
  const buyback = (pool: string) =>
    `IF(s.pool = '${pool}' AND s.evt_tx_signer = '${FEE_CLAIMER}' AND CAST(s.trade_direction AS INT) = 1, ${amount("included_fee_input_amount")}, 0)`;

  return `
    WITH
      configs AS (
        SELECT config, MAX(quote_mint) AS quote_mint,
          MAX(CAST(COALESCE(
            JSON_EXTRACT_SCALAR(config_parameters, '$.creator_trading_fee_percentage'),
            JSON_EXTRACT_SCALAR(config_parameters, '$.ConfigParameters.creator_trading_fee_percentage')
          ) AS DOUBLE)) / 100 AS creator_share
        FROM meteora_solana.dynamic_bonding_curve_evt_evtcreateconfigv2
        WHERE evt_executing_account = '${DBC_PROGRAM}'
          AND fee_claimer = '${FEE_CLAIMER}' AND leftover_receiver = '${LEFTOVER_RECEIVER}'
          AND evt_block_date >= DATE '${FIRST_CONFIG_DATE}'
        GROUP BY config
      ),
      graduated AS (
        SELECT DISTINCT m.account_pool AS pool, c.quote_mint, c.creator_share
        FROM meteora_solana.dynamic_bonding_curve_call_migration_damm_v2 m
        JOIN configs c ON c.config = m.account_config
        WHERE m.call_block_date >= DATE '${LAUNCH_DATE}'
      ),
      swaps AS (
        SELECT c.quote_mint, c.creator_share, ${amount("trading_fee")} AS lp_fee,
          ${amount("protocol_fee")} AS protocol_fee, ${amount("referral_fee")} AS referral_fee,
          ${buyback(TREID_CURVE)} AS buyback
        FROM meteora_solana.dynamic_bonding_curve_evt_evtswap2 s
        JOIN configs c ON c.config = s.config
        WHERE s.evt_executing_account = '${DBC_PROGRAM}'
          AND ${inWindow}
        UNION ALL
        -- graduated liquidity is locked in the same creator/treid split as the curve fees
        SELECT g.quote_mint, g.creator_share,
          COALESCE(${amount("claiming_fee")}, ${amount("trading_fee")}) + COALESCE(${amount("compounding_fee")}, 0),
          ${amount("protocol_fee")}, ${amount("referral_fee")},
          ${buyback(TREID_POOL)}
        FROM meteora_solana.cp_amm_evt_evtswap2 s
        JOIN graduated g ON g.pool = s.pool
        WHERE s.evt_executing_account = '${DAMM_V2_PROGRAM}'
          AND ${inWindow}
      )
    SELECT quote_mint,
      SUM(lp_fee) AS lp_fees, SUM(protocol_fee) AS meteora_fees, SUM(referral_fee) AS referral_fees,
      SUM(lp_fee * creator_share) AS creator_fees, SUM(buyback) AS buybacks
    FROM swaps
    GROUP BY quote_mint
  `;
};

const fetch = async (options: FetchOptions) => {
  assertDuneSolanaIndexed(options);
  const rows: Row[] = await queryDuneSql(options, getQuery(options));
  if (!rows.length) throw new Error(`treid: no swaps on Dune for ${options.dateString}`);

  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  for (const row of rows) {
    // coins can be paired with any token, only reliably priced quotes are counted
    if (!isCoreAsset(CHAIN.SOLANA, row.quote_mint)) continue;

    dailyFees.add(row.quote_mint, row.lp_fees + row.meteora_fees + row.referral_fees, LABEL.TRADING_FEES);

    dailyRevenue.add(row.quote_mint, row.lp_fees - row.creator_fees, LABEL.TO_TREID);
    dailyHoldersRevenue.add(ADDRESSES.solana.SOL, row.buybacks, LABEL.BUYBACKS);

    dailySupplySideRevenue.add(row.quote_mint, row.creator_fees, LABEL.TO_CREATORS);
    dailySupplySideRevenue.add(row.quote_mint, row.meteora_fees, LABEL.METEORA_FEES);
    dailySupplySideRevenue.add(row.quote_mint, row.referral_fees, LABEL.REFERRAL_FEES);
  }

  const dailyProtocolRevenue = dailyRevenue.clone();
  dailyProtocolRevenue.subtract(dailyHoldersRevenue, LABEL.TO_TREID);

  return { dailyFees, dailyUserFees: dailyFees.clone(), dailyRevenue, dailyProtocolRevenue, dailyHoldersRevenue, dailySupplySideRevenue };
};

const methodology = {
  Fees: "Trading fees on coins launched on treid: 1% of every trade on the bonding curve and in the graduated Meteora pool, plus the higher opening fee (sniper trap) that drops to 1% within a coin's first minutes. Excludes coin taxes and coins paired with tokens that have no reliable price.",
  UserFees: "Trading fees paid by traders of coins launched on treid, on the bonding curve and in graduated pools.",
  Revenue: "treid's share of the trading fees, after Meteora's protocol fee, referral fees and the coin creator's share (0-50%, fixed on-chain per coin).",
  ProtocolRevenue: "treid's share of the trading fees minus what it spends on $TREID buybacks.",
  HoldersRevenue: "SOL treid spends on buying back $TREID: half of the bought tokens is burned and half goes to $TREID stakers.",
  SupplySideRevenue: "The coin creators' share of the trading fees, Meteora's protocol fee and referral fees.",
};

const breakdownMethodology = {
  Fees: {
    [LABEL.TRADING_FEES]: "Trading fees on the bonding curve, including the sniper trap, and in graduated Meteora DAMM v2 pools.",
  },
  UserFees: {
    [LABEL.TRADING_FEES]: "Trading fees on the bonding curve, including the sniper trap, and in graduated Meteora DAMM v2 pools.",
  },
  Revenue: {
    [LABEL.TO_TREID]: "treid's share of the curve fees and of the fees earned by locked liquidity in graduated pools.",
  },
  ProtocolRevenue: {
    [LABEL.TO_TREID]: "treid's share of the trading fees, net of $TREID buybacks.",
  },
  HoldersRevenue: {
    [LABEL.BUYBACKS]: "SOL spent on $TREID buybacks: half of the tokens is burned, half goes to $TREID stakers.",
  },
  SupplySideRevenue: {
    [LABEL.TO_CREATORS]: "The coin creators' share of the curve fees and of the fees earned by locked liquidity in graduated pools.",
    [LABEL.METEORA_FEES]: "Meteora's cut of the trading fees on the curve and in graduated pools.",
    [LABEL.REFERRAL_FEES]: "Paid to the app that routed the trade, out of Meteora's cut.",
  },
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.SOLANA],
  start: LAUNCH_DATE,
  dependencies: [Dependencies.DUNE],
  isExpensiveAdapter: true,
  doublecounted: true, // Meteora DBC and DAMM v2 count the same trades
  allowNegativeValue: true, // buybacks spend fees of earlier days, so protocol revenue can go below zero
  methodology,
  breakdownMethodology,
};

export default adapter;
