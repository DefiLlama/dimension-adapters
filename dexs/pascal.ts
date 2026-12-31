import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { queryDuneSql } from "../helpers/dune";
import { assertDuneSolanaIndexed } from "../helpers/duneSolanaDex";

// Instruction layouts and fee formulas: https://docs.pascal.trade/#reading-onchain-data
const PROGRAM_ID = '3vCgc3aL1D6acmtiqtUgRSRDhep4PnVgs4jk86dGpg7j'
const DEPLOY_DATE = '2026-05-26'
const IX = { trade: 2, listMarket: 4, signedWithdrawal: 9, tradeV2: 15 }

const u64 = (offset: number) => `bytearray_to_bigint(bytearray_reverse(bytearray_substring(data, ${offset + 1}, 8)))`
const u32 = (offset: number) => `bytearray_to_integer(bytearray_reverse(bytearray_substring(data, ${offset + 1}, 4)))`
const bytes = (offset: number, length: number) => `bytearray_substring(data, ${offset + 1}, ${length})`
const isIx = (index: number) => `${bytes(0, 8)} = 0x${index.toString(16).padStart(2, '0')}00000000000000`
const builderFeeRate = (builderOffset: number, rateOffset: number) => `IF(${bytes(builderOffset, 32)} = 0x${'00'.repeat(32)}, 0, ${u32(rateOffset)})`

const fetch = async (options: FetchOptions) => {
  assertDuneSolanaIndexed(options)

  const [row] = await queryDuneSql(options, `
    WITH calls AS (
      SELECT data, (${isIx(IX.trade)} AND bytearray_length(data) = 664) OR (${isIx(IX.tradeV2)} AND bytearray_length(data) = 672) AS is_fill
      FROM solana.instruction_calls
      WHERE executing_account = '${PROGRAM_ID}' AND tx_success = true
        AND block_date = DATE '${options.dateString}' AND TIME_RANGE
    ),
    window_ixs AS (
      SELECT
        IF(is_fill, ${u64(600)}) AS chain_seq,
        IF(is_fill, ${u32(648)}) AS market_index,
        IF(is_fill, ${bytes(160, 32)}) AS symbol,
        IF(is_fill, CAST(${u64(608)} AS DOUBLE)) AS size,
        IF(is_fill, ${u64(328)} / 1e6) AS price,
        IF(is_fill, ${u32(660)} / 1e6) AS discount_share,
        IF(is_fill AND ${isIx(IX.tradeV2)}, ${u32(668)} / 1e6, 0) AS reward_share,
        IF(is_fill, (${builderFeeRate(128, 192)} + ${builderFeeRate(360, 424)}) / 1e6) AS builder_fee_rate,
        IF(${isIx(IX.signedWithdrawal)}, ${u64(240)} / 1e6) AS withdrawal_fee
      FROM calls
    ),
    listings AS (
      SELECT
        ${u64(8)} AS chain_seq,
        lead(${u64(8)}, 1, 9223372036854775807) OVER (PARTITION BY ${u32(48)} ORDER BY ${u64(8)}) AS next_chain_seq,
        ${u32(48)} AS market_index,
        ${bytes(16, 32)} AS symbol,
        ${u32(52)} / 1e6 AS taker_fee_rate,
        ${u32(56)} / 1e6 AS maker_rebate_share
      FROM solana.instruction_calls
      WHERE executing_account = '${PROGRAM_ID}' AND tx_success = true
        AND ${isIx(IX.listMarket)} AND bytearray_length(data) = 64
        AND block_date BETWEEN DATE '${DEPLOY_DATE}' AND DATE '${options.dateString}'
    ),
    fills AS (
      SELECT w.*, l.chain_seq IS NOT NULL AS listed, l.maker_rebate_share,
        w.size * w.price * (1 - w.price) * l.taker_fee_rate AS raw_taker_fee
      FROM window_ixs w
      LEFT JOIN listings l -- market slots are reused, so a fill uses the latest listing of its slot before it
        ON l.market_index = w.market_index AND l.symbol = w.symbol AND w.chain_seq > l.chain_seq AND w.chain_seq < l.next_chain_seq
    )
    SELECT
      count(*) AS program_ixs,
      count_if(size IS NOT NULL AND NOT listed) AS unlisted_fills,
      sum(size * price) AS volume,
      sum(size) AS notional_volume,
      sum(raw_taker_fee * (1 - discount_share)) AS taker_fees,
      sum(raw_taker_fee * maker_rebate_share) AS maker_rebates,
      sum(raw_taker_fee * (1 - discount_share - maker_rebate_share) * reward_share) AS referral_rewards,
      sum(size * price * (1 - price) * builder_fee_rate) AS builder_fees,
      sum(withdrawal_fee) AS withdrawal_fees
    FROM fills
  `)
  // Buffer flushes and no-ops run all day (~2,000 a day), so no instructions means Dune has not indexed the day.
  if (!(Number(row?.program_ixs) > 0)) throw new Error(`pascal: no program instructions indexed on Dune for ${options.dateString}`)
  if (Number(row.unlisted_fills) > 0) throw new Error(`pascal: ${row.unlisted_fills} fills without a market listing on ${options.dateString}`)

  const value = (key: string) => Number(row[key] ?? 0)
  const takerFees = value('taker_fees')
  const makerRebates = value('maker_rebates')
  const referralRewards = value('referral_rewards')
  const builderFees = value('builder_fees')
  const withdrawalFees = value('withdrawal_fees')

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
    dailyVolume: value('volume'),
    dailyNotionalVolume: value('notional_volume'),
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
    dailySupplySideRevenue,
  }
}

const FEES_BREAKDOWN = {
  'Taker Fees': "Taker fees on each fill: the market's taker fee rate times price times (1 - price) per contract, minus any referral discount.",
  'Withdrawal Fees': "Flat fee charged on each signed USDC withdrawal ($0.50).",
  'Builder Code Fees': "Fee an order's owner pays to the builder (app) named in the order: the order's builder fee rate times price times (1 - price) per contract.",
}

const REVENUE_BREAKDOWN = {
  'Taker Fees To Protocol': "Taker fees minus maker rebates and referral rewards, kept by Pascal.",
  'Withdrawal Fees To Protocol': "Withdrawal fees, kept by Pascal.",
}

const adapter: SimpleAdapter = {
  version: 1, // Dune query, run once per day
  fetch,
  chains: [CHAIN.SOLANA],
  start: '2026-06-22', // private beta launch; earlier fills were internal testing
  dependencies: [Dependencies.DUNE],
  isExpensiveAdapter: true,
  methodology: {
    Volume: "Cash traded on Pascal prediction markets: contracts filled times the fill price in USDC, each fill counted once.",
    NotionalVolume: "Contracts filled on Pascal prediction markets valued at their $1 payout, each fill counted once.",
    Fees: "Taker fees paid by traders (a fee rate times price times one minus price per contract, after referral discounts), flat fees on signed withdrawals, and builder code fees traders pay to the apps they trade through.",
    UserFees: "Taker fees paid by traders after referral discounts, flat fees on signed withdrawals, and builder code fees paid to the apps traders use.",
    SupplySideRevenue: "The share of taker fees rebated to the maker of each fill and paid to referrers, plus builder code fees, which go entirely to builders.",
    Revenue: "Taker fees kept by Pascal after maker rebates and referral rewards, plus withdrawal fees.",
    ProtocolRevenue: "Taker fees kept by Pascal after maker rebates and referral rewards, plus withdrawal fees.",
  },
  breakdownMethodology: {
    Fees: FEES_BREAKDOWN,
    UserFees: FEES_BREAKDOWN,
    SupplySideRevenue: {
      'Taker Fees To Makers': "Rebate to the maker of each fill: the market's maker rebate share of the taker fee before any referral discount.",
      'Taker Fees To Referrers': "Share of the taker fee net of the maker rebate paid to the trader's referrer.",
      'Builder Code Fees To Builders': "Builder code fees, paid in full to the builder named in the order.",
    },
    Revenue: REVENUE_BREAKDOWN,
    ProtocolRevenue: REVENUE_BREAKDOWN,
  },
}

export default adapter
