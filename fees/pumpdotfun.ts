// Changes to this adapter's revenue methodology require further approval before merging:
// a Trueo market depends on this data.

import ADDRESSES from '../helpers/coreAssets.json'
import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { queryDuneSql } from "../helpers/dune";
import { getSolanaReceived } from "../helpers/token";
import { METRIC } from '../helpers/metrics';
import { httpGet } from '../utils/fetchURL';
import { queryAllium } from '../helpers/allium';

// Pump.fun bonding-curve fees. Docs: https://pump.fun/docs/fees
//
// Per-trade fee history (% of trade size, paid by the trader):
//   < 2025-05-13               pump 1.00%  | creator 0.00%                       total 1.00%
//   2025-05-13 to 2025-09-15   pump 0.95%  | creator 0.05%                       total 1.00%
//   >= 2025-09-15              pump 0.95%  | creator 0.30%  OR  cashback 0.30%   total 1.25%
//     (Project Ascend introduced the 0.30% creator slice; Cashback Coins, from 2026-02-17,
//      redirect that same 0.30% slot back to traders/holders. Mutually exclusive per coin.)
//
// Data sources, in priority order:
//   * Primary  (>= 2025-11-05): decoded events in pumpdotfun_solana.pump_evt_tradeevent.
//                               Per-trade fee/creator/cashback splits are exact.
//   * Fallback (<  2025-11-05): wallet inflows from solana.account_activity (Dune
//                               query 4313339). Pump's slice only; creator slice is
//                               extrapolated via getCreatorFeeRatio.
//   * Buyback figure for HoldersRevenue: PUMP bought by the buyback wallets (on-chain).
//
// Revenue split rationale:
//   * ProtocolRevenue is pump's slice * era ratio (getProtocolRevenueRatio). We don't
//     subtract the buyback because it is funded by pump.fun + PumpSwap
//     + Terminal — subtracting it from this adapter alone would over-attribute.
//   * HoldersRevenue is the full buyback as-is. It won't sum exactly with ProtocolRevenue
//     to give Revenue, and that's intentional: child adapters don't report HoldersRevenue.
//
// Mayhem-mode trades are booked as 100% protocol revenue. On the TradeEvent path they are the rows
// with mayhem_mode = true or with one of the eight reserved Mayhem recipients as fee_recipient.
// Their fee is taken from the event itself, under the Mayhem label, and the inflow to the Mayhem
// program fee wallet (GesfTA3X2arioaHp8bbKdjG9vJtskViWACZoYvxp4twS) is not read: buys pay the
// wallet with a system transfer, but sells credit it as a direct lamport change that transfer
// tables don't see, and the WSOL the wallet receives is PumpSwap protocol fee already counted by
// fees/pump-swap. The pre-2025-11-05 fallback path still reads SOL/WSOL inflows to the wallet
// (getSolanaReceived).
//
// Validation (2025-07-14 → 2026-05-15, 305 days):
//   * Pre-cutoff wallet-inflow path matches fees.pump.fun pumpFeesSol to within +0.76%.
//   * Post-cutoff TradeEvent path matches pumpFeesSol to 0.00% on days the API gives a
//     clean per-product breakdown.
//   * From ~2026-04-20 the upstream API rolls PumpSwap into pumpFeesSol (sets
//     pumpAmmFeesSol = 0). Our adapter looks ~25% "low" vs the API on those days; that's
//     the API double-attributing, not an under-count here. csv_pumpdotfun + llama_pumpswap
//     reconciles to pumpFeesSol within ~7% across the bundling window.
//
// TODO: migration fees on the TradeEvent path (from 2025-11-05); the Dune path counts them via the migrator.

// Epoch boundaries (UTC midnight).
const CREATOR_FEE_INTRO_TS = 1747094400  // 2025-05-13: creator slice introduced (0.05%)
const PROJECT_ASCEND_TS    = 1757894400  // 2025-09-15: creator slice bumped to 0.30%
const BUYBACK_START_TS     = 1752451200  // 2025-07-14: PUMP buyback begins (100% of pump slice)
const BURN_POLICY_TS       = 1777334400  // 2026-04-28: buyback share drops to 50%
const TRADE_EVENT_START_TS = 1762300800  // 2025-11-05: pump_evt_tradeevent populated from here

// Creator fee as a fraction of pump's slice — used by the wallet-inflow fallback to
// reconstruct the creator portion when we only observe pump's wallet receipts.
function getCreatorFeeRatio(timestamp: number): number {
  if (timestamp < CREATOR_FEE_INTRO_TS) return 0
  if (timestamp < PROJECT_ASCEND_TS)    return 0.05 / 0.95
  return 0.30 / 0.95
}

// Fraction of pump's slice the protocol keeps (vs sending to the PUMP buyback).
// Era-based on purpose; see header comment for why we don't subtract the buyback.
function getProtocolRevenueRatio(timestamp: number): number {
  if (timestamp < BUYBACK_START_TS) return 1     // pre-buyback: 100% protocol
  if (timestamp < BURN_POLICY_TS)   return 0     // 2025-07-14+: 100% to buyback
  return 0.5                                     // 2026-04-28+: 50/50 split
}

// Mayhem-mode program fee wallet (receives both native SOL and WSOL).
const MAYHEM_FEE_WALLET = 'GesfTA3X2arioaHp8bbKdjG9vJtskViWACZoYvxp4twS'
// All fee recipients reserved for Mayhem coins: reserved_fee_recipient (the wallet above) and the seven
// reserved_fee_recipients in pump.fun's Global account, announced 2025-11-15.
// https://github.com/pump-fun/pump-public-docs/blob/main/docs/FEE_RECIPIENTS.md#reserved-fee-recipients
const MAYHEM_FEE_RECIPIENTS = [
  MAYHEM_FEE_WALLET,
  '4budycTjhs9fD6xw62VBducVTNgMgJJ5BgtKq7mAZwn6',
  '8SBKzEQU4nLSzcwF4a74F2iaUDQyTfjGndn6qUWBnrpR',
  '4UQeTP1T39KZ9Sfxzo3WR5skgsaP6NZa87BAkuazLEKH',
  '8sNeir4QsLsJdYpc9RZacohhK1Y5FLU3nC5LXgYB4aa6',
  'Fh9HmeLNUMVCvejxCtCL2DbYaRyBFVJ5xrWkLnMH6fdk',
  '463MEnMeGyJekNZFQSTUABBEbLnvMTALbT6ZmsxAbAdq',
  '6AUH3WEHucYZyC61hqpqYUWVto5qA5hjHuNQ32GNnNxA',
]
// Pump.fun migrator wallet: moves graduated bonding-curve liquidity to Raydium.
const PUMP_FUN_MIGRATOR = '39azUYFWPz3VHgKCf3VChUwbpURdCHRxjWVowf5jUJjg'

// App Fee, the docs' Platform Fee (https://pump.fun/docs/fees): 0.45% of pump.fun web and mobile app trades (0.40%
// with a referral code), sent by the app as its own transfer of SOL or USDC to a fee wallet since
// 2026-10-16 (first fee tx 2zHNmxmLAesNqGUkvPZgHidagwxDvKeP4KYR1j9icBX5Sr21YKHCdvUcw9rHh8wSDXfiP4BVD3euBKYYdi8Y5KUk
// at 00:47 UTC; the docs say 17 Oct). The fee wallets also receive plain treasury transfers, swap
// their own SOL and sweep to each other, so only inflows not signed by a fee wallet, in a tx that
// has a dex_solana.trades row, count. Conditional orders are the exception: the fee is paid in its
// own tx by PUMP_ORDER_PROGRAM out of the order vault. The referrer's cut is not split on-chain per trade (it is paid
// later from the pooled rewards wallet), so it cannot be separated and is not deducted. The 50%
// buyback policy covers bonding-curve, PumpSwap and Terminal revenue only, so the fee is all
// protocol revenue. Fees on mobile app trades (txs running PUMP_APP_PROGRAM) go to the pumpfun-app
// listing, this adapter keeps the rest (web trades and conditional orders).
const PLATFORM_FEE_START = '2026-10-16'
const PLATFORM_FEE_WALLETS = [
  'BNrYNyQZhdGRs8Rvi98WGTjhxab2wFTdGtVjW72RGyh4', // 2026-10-16 to 2026-10-19 20:17 UTC, also the rewards wallet
  'KfHbT5Jrr5SV3CDkQVCLiSNWyVv5DmuVaCzbAHrzMFQ', // from 2026-10-19 20:17 UTC, sweeps USDC to the rewards wallet
]
const NATIVE_SOL = 'So11111111111111111111111111111111111111111' // tokens_solana.transfers id for native SOL
// pump.fun conditional-order program, same upgrade authority (7gZufwwA...) as the bonding curve
const PUMP_ORDER_PROGRAM = 'Dsug6JqUcLJaTJCx7ufPREeHjnMakmVEAYSi5oaAEnzK'
// pump.fun mobile app program, wraps every mobile app swap (web trades never call it)
const PUMP_APP_PROGRAM = '6Vo3245eszAb5wuqEMw8mGdbfRUdKbHhDHP5LcaGuTAB'

const LABEL = {
  PumpFunAppFee:      'Pump Fun App Fees',
  PumpFunProtocolFee: 'Pump Fun Protocol Fees',
  PumpFunMayhemFee:   'Pump Fun Mayhem Fees',
  PumpFunCreatorFee:  'Pump Fun Creator Fees',
  PumpFunCashback:    'Pump Fun Cashback',
  PumpFunGraduationFee: 'Pump Fun Graduation Fees',
} as const

// Wallets used by the pre-cutoff fallback. https://dune.com/queries/4313339
// PUMP_FEE_RECIPIENTS: positive inflows here are counted as pump's slice.
// PUMP_FEE_EXCLUDE_TX_ADDRESSES: any tx that withdraws from one of these is dropped, to
//   filter out the fee-out movements (creator payouts, treasury sweeps, etc).
const PUMP_FEE_RECIPIENTS = [
  'CebN5WGQ4jvEPvsVU4EoHEpgzq1VV7AbicfhtW4xC9iM',
  '62qc2CNXwrYqQScmEdiZFFAnJR262PxWEuNQtxfafNgV',
  'FWsW1xNtWscwNmKv6wVsU1iTzRN6wmmk3MjxRP5tT7hz',
  '7hTckgnGnLQR6sdH7YkqFTAA7VwTfYFaZ6EhEsU3saCX',
  'AVmoTthdrX6tKt4nDjco2D775W2YK3sDhxPcMmzUAmTY',
  '9rPYyANsfQZw3DnDmKE3YCQF5E8oD89UXoHn9JFEhJUz',
  'G5UZAVbAf46s7cKWoyKu8kYTip9DGTpbLZ2qa9Aq69dP',
  '7VtfL8fvgNfhz17qKRMjzQEXgbdpnHHHQRh54R9jP2RJ',
]
// Reference only, not used in code: protocol fee recipients of the bonding curve and PumpSwap
// programs were rotated in November 2026, and the wallets above stop receiving on 2026-11-25.
// The TradeEvent path (and fees/pump-swap) reads the fee from the event, which names the new
// recipient and still reports the full fee, so the rotation needs no change. Each recipient
// receives half of the event fee, so wallet inflows are not the full fee.
//   2aSWZ3QXsNLVVBr1UB1HxSw7sqMRR2pv2qa5ohsTi5Gp
//   DrcDxWxLi3i7Yd7cTyCyd44DE7pwS9BvFxSsPx1c7XTv
//   EAN7utdjyxhKVaqA69DRyxW5ffBhnidRZfifmfhwUgPm
//   Fso3Ggq2Um1pQT6Uzq8wDicgRh62vANYZUT8uqJd2fXh
//   BWNNnhN6id5j71h5wfkzmXjnV2fgF9zA61FqGJJjnakw
//   Eh7hTLi6iMbT55jAEYVgtN5QaSb6z9Ytzwxs2LGG5qg4
//   3Mqk6qHEj7r3TFNFYjCP85a5venbp2mefYQTSKVVchBC
//   A3cm36KqisUXVTSRCK6VQ7kvXLene4gsbQedhcd5MujQ
const PUMP_FEE_EXCLUDE_TX_ADDRESSES = [
  '49AdQfhKyVgWKb1HPi6maQxm5tqJasePR9K6Mn67hEYA',
  'EkuimaBYybHvviYjtMXcnC7eg6WQmzLriDPtvh98fjRg',
  'CL9jPThhYnxvPSWNLhR4J7in13WvtMXXBGCe8LEhipmj',
  '94qWNrtmfn42h3ZjUZwWvK1MEo9uVmmrBPd2hpNjYDjb',
  '7xQYoUjUJF1Kg6WVczoTAkaNhn5syQYcbvjmFrhjWpx',
  'BWXT6RUhit9FfJQM3pBmqeFLPYmuxgmyhMGC5sGr8RbA',
  'Bvtgim23rfocUzxVX9j9QFxTbBnH8JZxnaGLCEkXvjKS',
  'FGptqdxjahafaCzpZ1T6EDtCzYMv7Dyn5MgBLyB3VUFW',
  'X5QPJcpph4mBAJDzc4hRziFftSbcygV59kRb2Fu6Je1',
  '7GFUN3bWzJMKMRZ34JLsvcqdssDbXnp589SiE33KVwcC',
]

// Mayhem fees: SOL + WSOL inflows to the program fee wallet, counted as 100% protocol.
async function addMayhemFees(options: FetchOptions, dailyFees: any, dailyRevenue: any, dailyProtocolRevenue: any) {
  const mayhem = options.createBalances()
  await getSolanaReceived({ options, balances: mayhem, target: MAYHEM_FEE_WALLET })
  const labeled = mayhem.clone(1, LABEL.PumpFunMayhemFee)
  dailyFees.addBalances(labeled)
  dailyRevenue.addBalances(labeled)
  dailyProtocolRevenue.addBalances(labeled)
}

// App Fee: SOL/USDC inflows to the fee wallet inside trade txs, split by whether the tx ran the
// mobile app program (shared with fees/pumpfun-app.ts).
export async function queryAppFees(options: FetchOptions, mobileApp: boolean): Promise<{ mint: string, amount: number }[]> {
  if (options.dateString < PLATFORM_FEE_START) return []
  return queryDuneSql(options, `
    WITH fee_in AS (
      SELECT tx_id, token_mint_address, amount, outer_executing_account
      FROM tokens_solana.transfers
      WHERE to_owner IN (${PLATFORM_FEE_WALLETS.map(a => `'${a}'`).join(', ')})
        AND tx_signer NOT IN (${PLATFORM_FEE_WALLETS.map(a => `'${a}'`).join(', ')})
        AND token_mint_address IN ('${NATIVE_SOL}', '${ADDRESSES.solana.SOL}', '${ADDRESSES.solana.USDC}')
        AND TIME_RANGE
    )
    , trades AS (
      -- mobile app swaps are CPI'd from the app program, so it is the trade_source
      SELECT tx_id, MAX(IF(trade_source = '${PUMP_APP_PROGRAM}', 1, 0)) AS is_app
      FROM dex_solana.trades
      WHERE TIME_RANGE AND tx_id IN (SELECT tx_id FROM fee_in)
      GROUP BY 1
    )
    SELECT
      CASE WHEN f.token_mint_address = '${NATIVE_SOL}' THEN '${ADDRESSES.solana.SOL}' ELSE f.token_mint_address END AS mint,
      CAST(SUM(f.amount) AS double) AS amount
    FROM fee_in f
    LEFT JOIN trades t ON f.tx_id = t.tx_id
    WHERE (f.outer_executing_account = '${PUMP_ORDER_PROGRAM}' OR t.tx_id IS NOT NULL)
      AND COALESCE(t.is_app, 0) = ${mobileApp ? 1 : 0}
    GROUP BY 1
  `, { extraUIDKey: mobileApp ? 'pump-app-fee-mobile' : 'pump-app-fee-web' })
}

async function addAppFees(options: FetchOptions, dailyFees: any, dailyRevenue: any, dailyProtocolRevenue: any) {
  for (const { mint, amount } of await queryAppFees(options, false)) {
    dailyFees.add(mint, amount, LABEL.PumpFunAppFee)
    dailyRevenue.add(mint, amount, LABEL.PumpFunAppFee)
    dailyProtocolRevenue.add(mint, amount, LABEL.PumpFunAppFee)
  }
}

// fees.pump.fun/api/buybacks → daily PUMP buyback USD. Fetched once per process and
// indexed by date. Used only for HoldersRevenue; see header comment for why we don't
// subtract it from ProtocolRevenue.
// let buybackData: any
// async function getDailyApiData(dateString: string): Promise<{ buybackUsd?: number } | undefined> {
//   if (!buybackData)
//     buybackData = httpGet('https://fees.pump.fun/api/buybacks').then(({ dailyBuybacks }) => {
//       const dateMap: any = {}
//       Object.entries(dailyBuybacks).forEach(([date, i]: any) => {
//         date = date.split('T')[0]
//         dateMap[date] = i
//       })
//       return dateMap
//     })
//   const dateMap = await buybackData
//   return dateMap[dateString]
// }

const PUMP_TOKEN_MINT = ADDRESSES.solana.PUMP
const PUMP_TOKEN_DECIMALS = 6;
// Wallets that buy PUMP on the market for the buyback (https://pump.fun/pump-token). Their
// daily PUMP inflows match the page's daily tokens bought to the token from 2025-07-15.
const BUYBACK_WALLETS = [
  '3vkpy5YHqnqJTnA5doWTpcgKyZiYsaXYzYM9wm8s3WTi', // 2025-07-15 to 2025-07-18
  '88uq8JNL6ANwmow1og7VQD4hte73Jpw8qsUP77BtF6iE', // 2025-07-20 to 2025-08-19
  '3YNxfRAEqKrGNCmx5JUfCD9er5djZToqSomzR2Yi8rqx', // 2025-08-20 to 2025-11-11
  '99mRw3EzdJZWEUjgp1nrU4WeHsukUBjbh7gYE7pm4F3c', // 2025-11-11 to 2026-11-04, also burns
  '9jHrTCwpDANHLNQz5cem6XLUBM8KiTWKe766Br6KVCXM', // 2026-03-09 to 2026-11-04, also burns
  // Routing changed 2026-11-04 08:10 UTC (wallets supplied by the pump.fun team): fees are swept
  // by the pump fee program (pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ, SweepBuyback) into the
  // pump wallet, each wallet swaps to PUMP via Jupiter and burns it (burnChecked).
  '2ifjKjqtETDeHXKsrRxeKWUuwUtXxNS4HepT6eftj6Qz', // from 2026-11-04, pump.fun + PumpSwap
  '78hoB7emUo7zF5kdNf9TFxzpLRKCy8Jgft5cu69Byuax', // from 2026-11-04, Trading Terminal
]
// Bought PUMP was parked here until the burn policy started, so moves from it are not buys.
const PUMP_BUYBACK_HOLDING_WALLET = 'G8CcfRffqZWHSAQJXLDfwbAkGE95SddUqVXnTrL4kqjm'

// Buybacks are counted when PUMP is bought, not when it is burned: before 2026-04-28 the
// bought PUMP was held, so burns would miss most of the history.
const fetchPumpBoughtAllium = async (options: FetchOptions) => {
  const internal = [...BUYBACK_WALLETS, PUMP_BUYBACK_HOLDING_WALLET].map(a => `'${a}'`).join(',')
  const query = `
    SELECT
      COALESCE(SUM(raw_amount) / 1e${PUMP_TOKEN_DECIMALS}, 0) AS pump_bought
    FROM solana.assets.transfers
    WHERE mint = '${PUMP_TOKEN_MINT}'
      AND to_address IN (${BUYBACK_WALLETS.map(a => `'${a}'`).join(',')})
      AND from_address NOT IN (${internal})
      AND type IN ('transfer', 'transferChecked')
      AND block_timestamp >= TO_TIMESTAMP_NTZ(${options.startTimestamp})
      AND block_timestamp <  TO_TIMESTAMP_NTZ(${options.endTimestamp})
  `;
  const data = await queryAllium(query);
  return data[0].pump_bought;
}

// Primary path (>= 2025-11-05): per-trade fee columns straight from the decoded event.
// Grouped by quote_mint so USDC-quoted pairs (introduced ~2026-05) are attributed in the
// correct token. quote_mint may be NULL on older rows / pre-IDL-update data → treat as SOL.
//
// Mayhem trades need both conditions: mayhem_mode is NULL on older rows, and Mayhem trades on the v3 path
// (first one 2026-10-03) have the zero key as fee_recipient because their fee stays on the curve until it is swept.
async function fetchFromTradeEvents(options: FetchOptions) {
  const mayhemRecipients = MAYHEM_FEE_RECIPIENTS.map(a => `'${a}'`).join(', ')
  const isMayhem = `COALESCE(mayhem_mode, false) OR fee_recipient IN (${mayhemRecipients})`
  const [rows, pumpBought] = await Promise.all([
    queryDuneSql(options, `
      SELECT
        quote_mint,
        SUM(IF(${isMayhem}, 0, fee)) AS pump_fee,
        SUM(IF(${isMayhem}, fee, 0)) AS mayhem_fee,
        SUM(creator_fee) AS creator_fee,
        SUM(cashback)    AS cashback
      FROM pumpdotfun_solana.pump_evt_tradeevent
      WHERE evt_block_time >= from_unixtime(${options.startTimestamp})
        AND evt_block_time <  from_unixtime(${options.endTimestamp})
      GROUP BY quote_mint
    `, { extraUIDKey: 'pump-trade-events' }),
    fetchPumpBoughtAllium(options),
  ])

  const feeRows: FeeRow[] = (rows ?? []).map((r: any) => ({
    mint:       normalizeQuoteMint(r.quote_mint),
    pumpFee:    +(r.pump_fee    ?? 0),
    creatorFee: +(r.creator_fee ?? 0),
    cashback:   +(r.cashback    ?? 0),
    mayhemFee:  +(r.mayhem_fee  ?? 0),
  }))

  return buildBalances(options, feeRows, pumpBought, false)
}

// Fallback path (< 2025-11-05): pump_evt_tradeevent isn't populated, so we read pump's
// slice from wallet inflows and reconstruct the creator slice with the era ratio.
// (Cashback didn't exist in this era, so we pass 0.)
// Txns with fee-recipient/internal outflows are dropped from the trade-fee bucket so wallet-to-wallet
// moves don't count. Graduation fees are the migrator's net SOL in txs that pay no fee wallet: it
// keeps what is left of each graduated curve after seeding the pool, and its sweeps to the fee
// wallets are left out, since they would book weeks of graduations on one day.
async function fetchFromDune(options: FetchOptions) {
  const feeRecipients = PUMP_FEE_RECIPIENTS.map(a => `'${a}'`).join(',')
  const excludeAddresses = [...PUMP_FEE_EXCLUDE_TX_ADDRESSES, ...PUMP_FEE_RECIPIENTS, PUMP_FUN_MIGRATOR].map(a => `'${a}'`).join(',')
  const relevantAddresses = [...new Set([...PUMP_FEE_EXCLUDE_TX_ADDRESSES, ...PUMP_FEE_RECIPIENTS, PUMP_FUN_MIGRATOR])].map(a => `'${a}'`).join(',')

  const [pumpFeeRows, pumpBought] = await Promise.all([
    queryDuneSql(options, `
      WITH fee_transactions AS (
        SELECT
          tx_id,
          SUM(CASE WHEN address IN (${feeRecipients}) AND balance_change > 0 THEN balance_change ELSE 0 END) AS fee_inflow,
          SUM(CASE WHEN address = '${PUMP_FUN_MIGRATOR}' THEN balance_change ELSE 0 END) AS migrator_change,
          MAX(CASE WHEN address IN (${excludeAddresses}) AND balance_change < 0 THEN 1 ELSE 0 END) AS has_exclusion
        FROM solana.account_activity
        WHERE tx_success = TRUE
          AND TIME_RANGE
          AND address IN (${relevantAddresses})
        GROUP BY tx_id
      )
      SELECT
        SUM(CASE WHEN has_exclusion = 0 THEN fee_inflow ELSE 0 END) / 1e9 AS total_sol_revenue,
        SUM(CASE WHEN fee_inflow = 0 THEN migrator_change ELSE 0 END) / 1e9 AS graduation_sol_revenue
      FROM fee_transactions
    `, { extraUIDKey: 'pump-fees' }),
    fetchPumpBoughtAllium(options),
  ])

  const pumpFee       = (pumpFeeRows?.[0]?.total_sol_revenue ?? 0) * 1e9
  const graduationFee = (pumpFeeRows?.[0]?.graduation_sol_revenue ?? 0) * 1e9
  const creatorFee = pumpFee * getCreatorFeeRatio(options.startTimestamp)

  return buildBalances(
    options,
    [{ mint: ADDRESSES.solana.SOL, pumpFee, creatorFee, cashback: 0, graduationFee }],
    pumpBought,
    true,
  )
}

type FeeRow = { mint: string, pumpFee: number, creatorFee: number, cashback: number, graduationFee?: number, mayhemFee?: number }

// Pump's tradeevent reports the quote as the System Program id ('11...11') for SOL-quoted
// pairs (and may emit null/empty pre-IDL-update). Everything else (e.g. USDC mint) is the
// real SPL mint and passes through unchanged.
const SYSTEM_PROGRAM = '11111111111111111111111111111111'
function normalizeQuoteMint(mint: string | null | undefined): string {
  if (!mint || mint === SYSTEM_PROGRAM || mint === ADDRESSES.solana.SOL) return ADDRESSES.solana.SOL
  return mint
}

// Shared balance assembly. All three callers (TradeEvent path, Dune fallback, future
// callers) flow through here so the bucket mapping lives in one place.
//
// Mapping rules:
//   pump slice      → Fees + Revenue (always),
//                     ProtocolRevenue * era ratio, HoldersRevenue * (1 - era ratio in spirit)
//                     [we use the on-chain buyback for Holders instead, see header]
//   creator slice   → Fees + SupplySideRevenue (paid out to coin creators)
//   cashback slice  → Fees + SupplySideRevenue (paid back to traders/holders of the coin)
//   mayhem fee      → Fees + Revenue + ProtocolRevenue (no splits); from the event on the
//                     TradeEvent path, from wallet inflows on the fallback path
async function buildBalances(
  options: FetchOptions,
  feeRows: FeeRow[],
  pumpBought: number,
  mayhemFromWalletInflows: boolean,
) {
  const dailyFees             = options.createBalances()
  const dailyRevenue          = options.createBalances()
  const dailyProtocolRevenue  = options.createBalances()
  const dailyHoldersRevenue   = options.createBalances()
  const dailySupplySideRevenue = options.createBalances()

  const protocolRatio = getProtocolRevenueRatio(options.startTimestamp)
  for (const { mint, pumpFee, creatorFee, cashback, graduationFee = 0, mayhemFee = 0 } of feeRows) {
    // Pump's slice: gross fee, also revenue. ProtocolRevenue is the era-ratio share.
    if (pumpFee > 0) {
      dailyFees.add(mint, pumpFee, LABEL.PumpFunProtocolFee)
      dailyRevenue.add(mint, pumpFee, LABEL.PumpFunProtocolFee)
      const protocol = pumpFee * protocolRatio
      if (protocol > 0) dailyProtocolRevenue.add(mint, protocol, LABEL.PumpFunProtocolFee)
    }
    // Supply-side: creator and cashback slices.
    if (creatorFee > 0) {
      dailyFees.add(mint, creatorFee, LABEL.PumpFunCreatorFee)
      dailySupplySideRevenue.add(mint, creatorFee, LABEL.PumpFunCreatorFee)
    }
    if (cashback > 0) {
      dailyFees.add(mint, cashback, LABEL.PumpFunCashback)
      dailySupplySideRevenue.add(mint, cashback, LABEL.PumpFunCashback)
    }
    if (graduationFee > 0) {
      dailyFees.add(mint, graduationFee, LABEL.PumpFunGraduationFee)
      dailyRevenue.add(mint, graduationFee, LABEL.PumpFunGraduationFee)
      dailyProtocolRevenue.add(mint, graduationFee, LABEL.PumpFunGraduationFee)
    }
    if (mayhemFee > 0) {
      dailyFees.add(mint, mayhemFee, LABEL.PumpFunMayhemFee)
      dailyRevenue.add(mint, mayhemFee, LABEL.PumpFunMayhemFee)
      dailyProtocolRevenue.add(mint, mayhemFee, LABEL.PumpFunMayhemFee)
    }
  }

  if (pumpBought > 0) dailyHoldersRevenue.addCGToken("pump-fun", pumpBought, METRIC.TOKEN_BUY_BACK)

  // Mayhem-mode fees on the fallback path, from wallet inflows. 100% protocol.
  if (mayhemFromWalletInflows) await addMayhemFees(options, dailyFees, dailyRevenue, dailyProtocolRevenue)
  await addAppFees(options, dailyFees, dailyRevenue, dailyProtocolRevenue)

  return { dailyFees, dailyRevenue, dailyProtocolRevenue, dailyHoldersRevenue, dailySupplySideRevenue }
}

// Route by date: pump_evt_tradeevent only exists from 2025-11-05; older days fall back
// to the wallet-inflow query.
const fetch: any = async (options: FetchOptions) => {
  return options.startOfDay < TRADE_EVENT_START_TS
    ? fetchFromDune(options)
    : fetchFromTradeEvents(options)
}

const breakdownMethodology = {
  Fees: {
    [LABEL.PumpFunProtocolFee]: "Pump's slice of the bonding-curve trade fee (1% pre-2025-05-13, 0.95% after).",
    [LABEL.PumpFunCreatorFee]: 'Creator slice of the bonding-curve trade fee (0.05% from 2025-05-13, 0.30% from Project Ascend / Sept 2025).',
    [LABEL.PumpFunCashback]: 'Cashback Coins slice — paid by traders; same 0.30% slot as the creator fee, mutually exclusive per coin (Cashback Coins from Feb 2026).',
    [LABEL.PumpFunMayhemFee]: 'Mayhem-mode trade fees (TradeEvent fee on trades flagged mayhem_mode or paid to a reserved Mayhem fee recipient; Mayhem program fee wallet inflows before 2025-11-05).',
    [LABEL.PumpFunGraduationFee]: "SOL pump.fun keeps from each graduated coin's bonding curve after seeding its Raydium pool, net of pool-creation costs, counted on the graduation day.",
    [LABEL.PumpFunAppFee]: '0.45% app fee on pump.fun website trades, since 16 October 2026.',
  },
  Revenue: {
    [LABEL.PumpFunAppFee]: '0.45% app fee on pump.fun website trades.',
    [LABEL.PumpFunProtocolFee]: "Pump's slice of the bonding-curve trade fee — kept by the protocol.",
    [LABEL.PumpFunMayhemFee]: 'Mayhem-mode fees (no creator/buyback split — 100% protocol).',
    [LABEL.PumpFunGraduationFee]: 'Graduation fees kept by the protocol when tokens migrate from Pump.fun bonding curves to Raydium.',
  },
  ProtocolRevenue: {
    [LABEL.PumpFunProtocolFee]: "Pump's slice kept by the protocol after the buyback share (100% pre-2025-07-14, 0% from 2025-07-14, 50% from 2026-04-28).",
    [LABEL.PumpFunMayhemFee]: 'Mayhem-mode fees.',
    [LABEL.PumpFunGraduationFee]: 'Graduation fees kept by the protocol.',
    [LABEL.PumpFunAppFee]: '0.45% app fee on pump.fun website trades.',
  },
  HoldersRevenue: {
    [METRIC.TOKEN_BUY_BACK]: 'PUMP bought back on the market by pump.fun buyback wallets (funded by all pump products).',
  },
  SupplySideRevenue: {
    [LABEL.PumpFunCreatorFee]: 'Creator fees paid out to coin creators.',
    [LABEL.PumpFunCashback]: 'Cashback returned to traders/holders of the coin (Cashback Coins).',
  },
}

const adapter: SimpleAdapter = {
  note: "Changes to this adapter's revenue methodology require further approval before merging: a Trueo market depends on this data.",
  version: 1,
  fetch,
  chains: [CHAIN.SOLANA],
  start: '2024-01-14',
  dependencies: [Dependencies.DUNE, Dependencies.ALLIUM],
  isExpensiveAdapter: true,
  allowNegativeValue: true,
  breakdownMethodology,
  methodology: {
    Fees: "Bonding-curve trade fees paid by users (pump's slice + creator/cashback slice), graduation fees, Mayhem-mode fees, and the app fee on pump.fun website trades.",
    Revenue: "Pump's slice of the bonding-curve trade fee plus graduation fees, Mayhem-mode fees and the website app fee.",
    ProtocolRevenue: "Pump's slice kept by the protocol after the buyback share, plus 100% of graduation fees, Mayhem fees and the website app fee. Era-based split: 100% pre-2025-07-14, 0% from 2025-07-14, 50% from 2026-04-28.",
    HoldersRevenue: "PUMP bought back on the market by pump.fun buyback wallets (funded by all pump products, so it won't sum exactly with ProtocolRevenue here).",
    SupplySideRevenue: "Creator fees paid out to coin creators and cashback returned to traders/holders of the coin.",
  },
}

export default adapter
