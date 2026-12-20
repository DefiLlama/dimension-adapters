import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { getMarkets } from "../dexs/hermes";

const USDC_UNIT = 1e6;

const fetch = async (options: FetchOptions) => {
  const markets = await getMarkets(options);
  // entry notional per side; within 0.8% of mark-valued OI on sampled dates, since 500-1000x positions can't drift far from entry
  const longs = await options.toApi.multiCall({ abi: "uint256:openLong", calls: markets });
  const shorts = await options.toApi.multiCall({ abi: "uint256:openShort", calls: markets });
  const long = longs.reduce((sum: number, v: any) => sum + Number(v), 0) / USDC_UNIT;
  const short = shorts.reduce((sum: number, v: any) => sum + Number(v), 0) / USDC_UNIT;

  const openInterestAtEnd = options.createBalances();
  const longOpenInterestAtEnd = options.createBalances();
  const shortOpenInterestAtEnd = options.createBalances();
  openInterestAtEnd.addUSDValue(long + short);
  longOpenInterestAtEnd.addUSDValue(long);
  shortOpenInterestAtEnd.addUSDValue(short);
  return { openInterestAtEnd, longOpenInterestAtEnd, shortOpenInterestAtEnd };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: false, // OI is a snapshot at the window end; hourly records would be summed into the daily value
  fetch,
  chains: [CHAIN.ELYSIUM],
  start: "2026-12-06",
  methodology: {
    OpenInterest: "Open long and short positions in every HERMES market at the end of the period, valued at their entry notional in USDC.",
  },
};

export default adapter;
