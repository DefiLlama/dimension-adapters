import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { queryDuneSql } from "../helpers/dune";
import { assertDuneSolanaIndexed } from "../helpers/duneSolanaDex";
import { IX, PASCAL_DEPLOY_DATE, PASCAL_START_DATE, assertPascalActivity, bytes, isIx, pascalActivityCte, pascalFillsCte, pascalIxCalls, pxFee, u32, u64 } from "../helpers/pascal";

// Fees are recomputed per fill from the trade and its market's listing, as the program does; formulas and fields:
// https://docs.pascal.trade/#reading-onchain-data. Their exchange share plus withdrawal fees reconciles exactly with
// the on-chain Config operator_fees counter. Builder fees go to builders (https://docs.pascal.trade/#builder-codes), not operator_fees.
const fetch = async (options: FetchOptions) => {
  assertDuneSolanaIndexed(options)

  const rows: Record<string, number | null>[] = await queryDuneSql(options, `
    WITH ${pascalActivityCte}, ${pascalFillsCte},
    listings AS (
      SELECT
        ${u64(8)} AS chain_seq, -- chainSeq
        ${u32(48)} AS market_index, -- marketIndex
        ${bytes(16, 32)} AS symbol, -- symbol
        ${u32(52)} AS taker_fee_rate, -- takerFeeRate (1e6 = 100%)
        ${u32(56)} AS maker_rebate_share -- makerRebateShare
      ${pascalIxCalls}
        AND ${isIx(IX.accumulateListMarket)} AND bytearray_length(data) = 64
        AND block_date >= DATE '${PASCAL_DEPLOY_DATE}' -- all listings since deployment, not a window filter
    ),
    listing_ranges AS (
      SELECT *, lead(chain_seq, 1, 9223372036854775807) OVER (PARTITION BY market_index ORDER BY chain_seq) AS next_chain_seq
      FROM listings
    ),
    fills AS (
      SELECT t.discount_share, t.reward_share, t.symbol, l.symbol AS listed_symbol, l.maker_rebate_share,
        ${pxFee('l.taker_fee_rate')} AS raw_taker_fee,
        ${pxFee('t.taker_builder_rate')} + ${pxFee('t.maker_builder_rate')} AS builder_fee -- each paid by that order's owner
      FROM trades t
      LEFT JOIN listing_ranges l -- the latest listing of the fill's market slot before the fill
        ON l.market_index = t.market_index AND t.chain_seq > l.chain_seq AND t.chain_seq < l.next_chain_seq
    ),
    fees AS (
      SELECT *,
        raw_taker_fee - raw_taker_fee * discount_share / 1000000 AS taker_fee,
        raw_taker_fee * maker_rebate_share / 1000000 AS maker_rebate
      FROM fills
    ),
    withdrawals AS (
      SELECT ${u64(240)} AS fee_charged -- feeCharged (micro-USD)
      ${pascalIxCalls}
        AND ${isIx(IX.accumulateSignedWithdrawal)}
        AND TIME_RANGE
    )
    SELECT
      (SELECT program_ixs FROM activity) AS program_ixs,
      (SELECT count(*) FROM fees) AS fills,
      (SELECT count_if(listed_symbol IS NULL OR listed_symbol <> symbol) FROM fees) AS unmatched_fills,
      (SELECT sum(taker_fee) FROM fees) AS taker_fees,
      (SELECT sum(maker_rebate) FROM fees) AS maker_rebates,
      (SELECT sum((taker_fee - maker_rebate) * reward_share / 1000000) FROM fees) AS referral_rewards,
      (SELECT sum(builder_fee) FROM fees) AS builder_fees,
      (SELECT sum(fee_charged) FROM withdrawals) AS withdrawal_fees
  `)
  const row = rows?.[0]
  if (!row) throw new Error(`pascal: no result row from Dune for ${options.dateString}`)
  assertPascalActivity(row.program_ixs, options.dateString)
  // Every fill must find the listing of its market (the program rejects a fill whose symbol differs from the market's).
  if (Number(row.unmatched_fills) > 0) throw new Error(`pascal: ${row.unmatched_fills} fills without a matching market listing on ${options.dateString}`)

  // The program was active in the window, so null sums mean no fills / withdrawals: a genuine zero.
  const micro = (v: number | null) => Number(v ?? 0) / 1e6
  const takerFees = micro(row.taker_fees)
  const makerRebates = micro(row.maker_rebates)
  const referralRewards = micro(row.referral_rewards)
  const withdrawalFees = micro(row.withdrawal_fees)
  const builderFees = micro(row.builder_fees)

  const dailyFees = options.createBalances()
  const dailyRevenue = options.createBalances()
  const dailySupplySideRevenue = options.createBalances()

  dailyFees.addUSDValue(takerFees, 'Taker Fees')
  dailyFees.addUSDValue(withdrawalFees, 'Withdrawal Fees')
  dailyFees.addUSDValue(builderFees, 'Builder Code Fees')

  dailySupplySideRevenue.addUSDValue(makerRebates, 'Taker Fees To Makers')
  dailySupplySideRevenue.addUSDValue(referralRewards, 'Taker Fees To Referrers')
  dailySupplySideRevenue.addUSDValue(builderFees, 'Builder Code Fees To Builders')

  dailyRevenue.addUSDValue(takerFees - makerRebates - referralRewards, 'Taker Fees To Protocol')
  dailyRevenue.addUSDValue(withdrawalFees, 'Withdrawal Fees To Protocol')

  return {
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
    dailySupplySideRevenue,
  }
}

const FEES_BREAKDOWN = {
  'Taker Fees': "Fees paid by the taker of each fill: the market's taker fee rate times price times (1 - price) per contract, minus any referral discount.",
  'Withdrawal Fees': "Flat fee charged on each signed USDC withdrawal.",
  'Builder Code Fees': "Fee an order's owner pays on top to the builder (app) named in the order, at the order's builder fee rate times price times (1 - price) per contract.",
}

const REVENUE_BREAKDOWN = {
  'Taker Fees To Protocol': "Taker fees minus maker rebates and referral rewards, credited to Pascal.",
  'Withdrawal Fees To Protocol': "Withdrawal fees, credited to Pascal.",
}

const adapter: SimpleAdapter = {
  version: 1, // Dune query, run once per day
  fetch,
  chains: [CHAIN.SOLANA],
  start: PASCAL_START_DATE, // private beta launch; earlier fills were internal pre-launch testing
  dependencies: [Dependencies.DUNE],
  isExpensiveAdapter: true,
  methodology: {
    Fees: "Taker fees paid by traders on Pascal prediction markets (a fee rate times price times one minus price per contract, after referral discounts), flat fees paid on signed withdrawals, and builder code fees traders pay to apps they trade through (https://docs.pascal.trade/#builder-codes).",
    UserFees: "Taker fees paid by traders on Pascal prediction markets (after referral discounts), flat fees paid on signed withdrawals, and builder code fees paid to apps traders use.",
    SupplySideRevenue: "The share of taker fees rebated to the makers of each fill and paid to referrers, plus builder code fees, which go entirely to the builders.",
    Revenue: "Taker fees kept by Pascal after maker rebates and referral rewards, plus withdrawal fees.",
    ProtocolRevenue: "Taker fees kept by Pascal after maker rebates and referral rewards, plus withdrawal fees.",
  },
  breakdownMethodology: {
    Fees: FEES_BREAKDOWN,
    UserFees: FEES_BREAKDOWN,
    SupplySideRevenue: {
      'Taker Fees To Makers': "Rebate paid to the maker of each fill: the market's maker rebate share (set at listing) of the taker fee before any referral discount.",
      'Taker Fees To Referrers': "Share of the taker fee net of the maker rebate paid to the trader's referrer.",
      'Builder Code Fees To Builders': "Builder code fees, credited in full to the builder named in the order.",
    },
    Revenue: REVENUE_BREAKDOWN,
    ProtocolRevenue: REVENUE_BREAKDOWN,
  },
}

export default adapter
