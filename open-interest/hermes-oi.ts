import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { MARKETS } from "../dexs/hermes";

// HERMES open interest: every market's open long and short size (USDC notional at entry, 6 decimals), read from each
// PerpMarket contract (openLong / openShort) at the end of the period. Volume: dexs/hermes.ts.
const USDC = 1e6;

const fetch = async (options: FetchOptions) => {
  const openInterestAtEnd = options.createBalances();
  const longOpenInterestAtEnd = options.createBalances();
  const shortOpenInterestAtEnd = options.createBalances();
  // (a market added later than the period reads as empty)
  const longs = await options.toApi.multiCall({ abi: "uint256:openLong", calls: MARKETS, permitFailure: true });
  const shorts = await options.toApi.multiCall({ abi: "uint256:openShort", calls: MARKETS, permitFailure: true });
  MARKETS.forEach((_, i) => {
    const long = Number(longs[i] ?? 0) / USDC, short = Number(shorts[i] ?? 0) / USDC;
    longOpenInterestAtEnd.addUSDValue(long);
    shortOpenInterestAtEnd.addUSDValue(short);
    openInterestAtEnd.addUSDValue(long + short);
  });
  return { openInterestAtEnd, longOpenInterestAtEnd, shortOpenInterestAtEnd };
};

const adapter: SimpleAdapter = {
  version: 2,
  // OI is a snapshot read at the period's end: hourly records would be summed into the daily value
  pullHourly: false,
  fetch,
  chains: [CHAIN.ELYSIUM],
  start: "2026-12-06",
  methodology: {
    OpenInterest: "Long and short position size (USDC notional at entry) open in every HERMES market at the end of the period, read from each market contract. Each market is counted once.",
  },
};

export default adapter;
