import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import ADDRESSES from "../../helpers/coreAssets.json";
import { CHAIN } from "../../helpers/chains";
import { queryAllium } from "../../helpers/allium";
import { assertComplete, programEventsSql, u64, u8 } from "../../helpers/alliumSolanaEvents";

// Program ID: https://solscan.io/account/DRVSpZ2YUYYKgZP8XtLhAGtT1zYSCKzeHfb4DgRnrgqD
// Report layout (@deriverse/kit 1.0.77, dist/logs_models.js):
//   LogType.spotFees = 15 (0x0F), SpotFeesReportModel = 32 bytes: fees i64 @8 | refPayment i64 @16 | seqNo i64 @24
// Every listed spot market (SOL/USDC, cbBTC/USDC, USDT/USDC) uses USDC as its currency token (6 decimals).
// Taker fee rates are dynamic per market and over time, so fees are summed directly from spotFees reports.
// LP vs protocol fee allocation (InstrAccountHeaderModel.protocolFeesAlloc) can change as often as weekly per market
// and is not logged in historical trade reports, so Revenue / ProtocolRevenue / SupplySideRevenue are omitted until
// verified per-market historical splits are available (skipBreakdownValidation: true).
const PROGRAM_ID = "DRVSpZ2YUYYKgZP8XtLhAGtT1zYSCKzeHfb4DgRnrgqD";

const SPOT_FEES_REPORT = { tag: "0F", size: 2 * 32 };

const METRIC = {
  TAKER_FEES: "Taker Fees",
};

const fetch = async (options: FetchOptions) => {
  // i64 amounts are read as unsigned, so a set top byte (a negative amount) is counted and stops the run
  const rows = await queryAllium(`${programEventsSql(PROGRAM_ID, options)},
  reports AS (
    SELECT data FROM program_events WHERE ${u8("data", 0)} = '${SPOT_FEES_REPORT.tag}'
  ),
  totals AS (
    SELECT
      COALESCE(SUM(${u64("data", 8)}), 0)::VARCHAR AS taker_fees,
      COUNT_IF(${u8("data", 15)} >= '80') AS negative_amounts
    FROM reports
    WHERE LENGTH(data) = ${SPOT_FEES_REPORT.size}
  )
  SELECT checks.*, totals.*,
    (SELECT COUNT(*) FROM reports WHERE LENGTH(data) != ${SPOT_FEES_REPORT.size}) AS misread_events
  FROM checks, totals`);

  const [row] = rows;
  assertComplete(row, "deriverse", options);
  if (Number(row.misread_events) > 0)
    throw new Error(`deriverse: ${row.misread_events} spotFees reports have a layout the adapter does not decode`);
  if (Number(row.negative_amounts) > 0)
    throw new Error(`deriverse: ${row.negative_amounts} spotFees reports carry a negative fee amount`);

  const dailyFees = options.createBalances();
  dailyFees.add(ADDRESSES.solana.USDC, row.taker_fees, METRIC.TAKER_FEES);

  return { dailyFees, dailyUserFees: dailyFees.clone() };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.SOLANA],
  start: "2026-04-27",
  dependencies: [Dependencies.ALLIUM],
  // LP vs protocol allocation varies per market and can change weekly without being logged on each trade report
  skipBreakdownValidation: true,
  methodology: {
    Fees: "Gross taker fees charged on Deriverse spot trades, summed directly from the spot program's on-chain spotFees reports in USDC. LP and protocol revenue splits are omitted because the per-market allocation changes over time and is not logged in historical trade reports.",
    UserFees: "Gross taker fees paid by traders on Deriverse spot trades.",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.TAKER_FEES]: "Gross fees charged to takers on spot trades, read directly from each spotFees report of the spot program.",
    },
    UserFees: {
      [METRIC.TAKER_FEES]: "Gross fees charged to takers on spot trades, read directly from each spotFees report of the spot program.",
    },
  },
};

export default adapter;
