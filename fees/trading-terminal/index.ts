// Changes to this adapter's revenue methodology require further approval before merging:
// a Trueo market depends on this data.

import ADDRESSES from '../../helpers/coreAssets.json'
import { addGasTokensReceived, addTokensReceived, getETHReceived } from '../../helpers/token';
// source: https://dune.com/queries/5028370/8311321

import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { queryDuneResult, queryDuneSql } from "../../helpers/dune";

const LABELS = {
  TRADING_TERMINAL_FEES: 'Trading Terminal Fees',
  TRADING_TERMINAL_FEES_TO_PROTOCOL: 'Trading Terminal Fees To Protocol',
  CASHBACK_REFERRAL_PAYOUTS: 'Cashback/Referral Payouts',
} as const

const solanaConfig = {
  mainFeeWallet: 'J5XGHmzrRmnYWbmw45DbYkdZAU2bwERFZ11qCDXPvFB5',
  feeCashbackWallet: 'DoAsxPQgiyAxyaJNvpAAUb2ups6rbJRdYrCPyWxwRxBb',
}

// From collectorFrom the routers pay each trade's fee to this fee collector instead of the Safe, and from
// collectorSettlesFrom the collector forwards part of it to the Safe in Multicall3 aggregate3Value batches.
// On Ethereum the routers also paid the vault 0x4201...b8b6 from 2026-04-27; its owner withdrew to the collector.
const FEE_COLLECTOR = '0xA32381064527D25Da1A5889Dec319361EcD1773f'
const MULTICALL3 = '0xcA11bde05977b3631167028862bE2a173976CA11'

const evmChainConfig: any = {
  [CHAIN.ETHEREUM]: {
    feeWallet: '0xa74FA823bC8617fa320A966b3d11B0f722eF09eE',
    feeCollectors: [FEE_COLLECTOR, '0x420180056bcb4cd92e8b51ffcda5fe03a881b8b6'],
    collectorFrom: '2026-04-27',
    collectorSettlesFrom: '2026-04-30',
  },
  [CHAIN.BSC]: {
    feeWallet: '0x2b0A28A0A9197F8Af5d1B8371C048e92Dd78B640',
    feeCollectors: [FEE_COLLECTOR],
    collectorFrom: '2026-04-08',
    collectorSettlesFrom: '2026-04-29',
  },
  [CHAIN.BASE]: {
    feeWallet: '0x16388de42c5829fD0E88c8Eb001eF43bfc93F177',
    feeCollectors: [FEE_COLLECTOR],
    collectorFrom: '2026-05-05',
    collectorSettlesFrom: '2026-06-03',
  },
}

async function fetchSolana(options: FetchOptions) {
  const { mainFeeWallet, feeCashbackWallet } = solanaConfig
  // Each trade fee is split in-tx: the protocol portion lands in mainFeeWallet (swept to treasury)
  // and the cashback/referral portion lands in feeCashbackWallet (paid out to ~thousands of users).
  // Fees = the full charge = every non-internal inflow to BOTH wallets. The previous query took
  // MAX(inflow) per tx (dropping the smaller split leg, ~32%) and inner-joined dex_solana.trades
  // (dropping undecoded Pump/router trades, ~24% more), which understated fees ~2x and made the
  // ~46% cashback look like ~90%, crushing revenue.
  const query = `
    WITH
    interfundTransfers AS (
      SELECT
        tx_id
      FROM
        solana.account_activity
      WHERE
        TIME_RANGE
        AND tx_success
        AND address IN ('${mainFeeWallet}', '${feeCashbackWallet}')
      GROUP BY tx_id
      HAVING
        SUM(CASE WHEN address = '${mainFeeWallet}' AND balance_change < 0 THEN 1 ELSE 0 END) > 0
        AND SUM(CASE WHEN address = '${feeCashbackWallet}' AND balance_change > 0 THEN 1 ELSE 0 END) > 0
    ),
    feeInflows AS (
      SELECT
        COALESCE(SUM(balance_change), 0) AS fee_amount
      FROM
        solana.account_activity
      WHERE
        TIME_RANGE
        AND address IN ('${mainFeeWallet}', '${feeCashbackWallet}')
        AND tx_success
        AND balance_change > 0
        AND NOT (address = '${feeCashbackWallet}' AND tx_id IN (SELECT tx_id FROM interfundTransfers))
    ),
    cashbackPayouts AS (
      SELECT
        COALESCE(SUM(-balance_change), 0) AS payout_amount
      FROM
        solana.account_activity
      WHERE
        TIME_RANGE
        AND address = '${feeCashbackWallet}'
        AND tx_success
        AND balance_change < 0
    )
    SELECT
      (SELECT fee_amount FROM feeInflows) AS fee,
      (SELECT payout_amount FROM cashbackPayouts) AS cashback_payout_amount
  `;

  let tradingFees = 0;
  let cashbackPayouts = 0;
  // Days up to 2026-06-23 are served from the precomputed per-day Dune results
  // (https://dune.com/queries/7788861) to avoid re-running the full Solana scan on
  // every historical refill; newer days run the live query built above.
  if (options.startOfDay <= 1782172800) {
    const cached = await queryDuneResult(options, '7788861');
    const matched = cached.find(
      (row: any) => typeof row.day === 'string' && row.day.slice(0, 10) === options.dateString,
    );
    if (!matched) {
      throw new Error(`No cached trading-terminal result for ${options.dateString}; re-run dune query 7788861`);
    }
    tradingFees = Number(matched.fee_lamports ?? 0);
    cashbackPayouts = Number(matched.cashback_payout_lamports ?? 0);
  } else {
    const [row] = await queryDuneSql(options, query);
    tradingFees = Number(row?.fee ?? 0);
    cashbackPayouts = Number(row?.cashback_payout_amount ?? 0);
  }

  const dailyFees = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const dailyRevenue = options.createBalances();

  dailyFees.add(ADDRESSES.solana.SOL, tradingFees, LABELS.TRADING_TERMINAL_FEES);
  dailySupplySideRevenue.add(ADDRESSES.solana.SOL, cashbackPayouts, LABELS.CASHBACK_REFERRAL_PAYOUTS);
  // Revenue = the protocol's portion = fees minus what the cashback wallet pays back out to
  // users/referrers. (Buyback/burn is a lumpy treasury distribution funded out of this retained
  // revenue, not a daily fee deduction, so it is intentionally not subtracted here.)
  dailyRevenue.add(ADDRESSES.solana.SOL, tradingFees - cashbackPayouts, LABELS.TRADING_TERMINAL_FEES_TO_PROTOCOL);

  return { dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue, dailySupplySideRevenue }
}

async function fetchEvm(options: FetchOptions) {
  const config = evmChainConfig[options.chain]
  // revenue: what reaches the Safe
  const revenue = await addGasTokensReceived({
    options,
    balances: options.createBalances(),
    multisig: config.feeWallet,
  })
  await addTokensReceived({
    options,
    balances: revenue,
    target: config.feeWallet,
  })

  // fees: what the routers pay, to the Safe directly or to the fee collector; the collector's
  // Multicall3 batches into the Safe are skipped, they are part of what the collector already received
  const collectors = options.dateString >= config.collectorFrom ? config.feeCollectors : []
  const fromCollectors = config.feeCollectors.map((a: string) => a.toLowerCase())
  const fees = await addGasTokensReceived({
    options,
    balances: options.createBalances(),
    multisig: config.feeWallet,
    blacklist_fromAddresses: options.dateString >= config.collectorSettlesFrom ? [MULTICALL3, FEE_COLLECTOR] : [],
  })
  await getETHReceived({ options, balances: fees, targets: [...collectors] })
  await addTokensReceived({
    options,
    balances: fees,
    targets: [config.feeWallet, ...collectors],
    logFilter: (log: any) => !fromCollectors.includes(log.from),
  })
  return { fees, revenue }
}

export const fetch = async (options: FetchOptions) => {
  if (options.chain === CHAIN.SOLANA) return fetchSolana(options)

  const { fees, revenue } = await fetchEvm(options)
  const dailyFees = fees.clone(1, LABELS.TRADING_TERMINAL_FEES)
  const dailyRevenue = revenue.clone(1, LABELS.TRADING_TERMINAL_FEES_TO_PROTOCOL)

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
  }
}

export const breakdownMethodology = {
  Fees: {
    [LABELS.TRADING_TERMINAL_FEES]: 'Fees charged on each trade executed through the trading terminal.',
  },
  Revenue: {
    [LABELS.TRADING_TERMINAL_FEES_TO_PROTOCOL]: 'Trading terminal fees retained by the protocol after cashback/referral payouts.',
  },
  ProtocolRevenue: {
    [LABELS.TRADING_TERMINAL_FEES_TO_PROTOCOL]: 'Trading terminal fees retained by the protocol after cashback/referral payouts.',
  },
  SupplySideRevenue: {
    [LABELS.CASHBACK_REFERRAL_PAYOUTS]: 'All outbound transfers from the cashback/referral wallet.',
  },
}

const adapter: SimpleAdapter = {
  note: "Changes to this adapter's revenue methodology require further approval before merging: a Trueo market depends on this data.",
  version: 1,
  fetch,
  chains: [CHAIN.SOLANA, CHAIN.ETHEREUM, CHAIN.BSC, CHAIN.BASE],
  dependencies: [Dependencies.DUNE, Dependencies.ALLIUM],
  start: '2025-10-24',
  isExpensiveAdapter: true,
  breakdownMethodology,
  methodology: {
    Fees: "Trading fees paid by users while using Pump Trading Terminal(previously known as Padre). On Ethereum, BSC and Base, the fees the routers pay to the Terminal's Safe or to its fee collector.",
    Revenue: "Trading terminal fees retained by Pump.fun after cashback/referral payouts. On Ethereum, BSC and Base, the fees that reach the Terminal's Safe.",
    ProtocolRevenue: "Trading terminal fees retained by Pump.fun after cashback/referral payouts. On Ethereum, BSC and Base, the fees that reach the Terminal's Safe.",
    SupplySideRevenue: "All outbound transfers from the cashback/referral wallet.",
  },
  allowNegativeValue: true,
};

export default adapter;
