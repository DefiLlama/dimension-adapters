import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import ADDRESSES from "../../helpers/coreAssets.json";
import { CHAIN } from "../../helpers/chains";
import { queryAllium } from "../../helpers/allium";
import { assertComplete, programEventsSql, u64, u8 } from "../../helpers/alliumSolanaEvents";

// https://solscan.io/account/DRVSpZ2YUYYKgZP8XtLhAGtT1zYSCKzeHfb4DgRnrgqD
const PROGRAM_ID = "DRVSpZ2YUYYKgZP8XtLhAGtT1zYSCKzeHfb4DgRnrgqD";

// SpotFeesReportModel in @deriverse/kit 1.0.77 (dist/logs_models.js): tag 15, 32 bytes, fees i64 at byte 8, in USDC
const SPOT_FEES_REPORT = { tag: "0F", hexLength: 2 * 32 };

const METRIC = {
  TAKER_FEES: "Taker Fees",
};

const fetch = async (options: FetchOptions) => {
  const [row] = await queryAllium(`${programEventsSql(PROGRAM_ID, options)},
  reports AS (
    SELECT data FROM program_events WHERE ${u8("data", 0)} = '${SPOT_FEES_REPORT.tag}'
  )
  SELECT checks.*,
    (SELECT COALESCE(SUM(${u64("data", 8)}), 0)::VARCHAR FROM reports WHERE LENGTH(data) = ${SPOT_FEES_REPORT.hexLength}) AS taker_fees,
    (SELECT COUNT(*) FROM reports WHERE LENGTH(data) != ${SPOT_FEES_REPORT.hexLength}) AS misread_events
  FROM checks`);

  assertComplete(row, "deriverse", options);
  if (Number(row.misread_events) > 0)
    throw new Error(`deriverse: ${row.misread_events} spotFees reports have a layout the adapter does not decode`);

  const dailyFees = options.createBalances();
  dailyFees.add(ADDRESSES.solana.USDC, row.taker_fees, METRIC.TAKER_FEES);

  return { dailyFees, dailyUserFees: dailyFees };
};

const adapter: SimpleAdapter = {
  // v1: the Solana query throws until Allium has indexed past the window end (10-40 min lag), which most hourly runs would hit
  version: 1,
  fetch,
  chains: [CHAIN.SOLANA],
  start: "2026-04-27",
  dependencies: [Dependencies.ALLIUM],
  // the LP vs protocol fee allocation is a per-market setting that changes over time and is not logged per trade
  skipBreakdownValidation: true,
  methodology: {
    Fees: "Taker fees paid by traders on Deriverse spot trades, before maker rebates, referral payments and the liquidity pool share.",
    UserFees: "Taker fees paid by traders on Deriverse spot trades.",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.TAKER_FEES]: "Taker fees paid by traders on Deriverse spot trades, before maker rebates, referral payments and the liquidity pool share.",
    },
    UserFees: {
      [METRIC.TAKER_FEES]: "Taker fees paid by traders on Deriverse spot trades.",
    },
  },
};

export default adapter;
